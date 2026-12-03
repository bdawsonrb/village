import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, Timer, ToolCallInput, ToolCallResult, ToolCheckResult } from 'claude-code'

import type { CodexGuest, CodexUse, Team } from '../types'
import { loadConfig } from './config'
import { ENDED, LEAD, SUBAGENT_LINGER_MS } from './model'
import { creditCodex } from './runlog'
import { holding } from './scene'
import { getModel } from './team'

export type Guest = CodexGuest
type Running = Guest & { output?: string; backgroundTaskId?: string; warned?: true }
const view = atom({ plugin: 'village', key: 'codexGuests' } as const, [] as Guest[])
const useView = atom({ plugin: 'village', key: 'codexUse' } as const, { calls: [] } as CodexUse)
// shortcut: guests and their poll bindings last only for this module load; reconstruct active Bash calls here to survive reloads.
const active = new Map<string, Running>()
let poll: Timer | undefined
let home: Promise<string> | undefined
let polling = false

export function getGuests($: EngineInterface) { return read($, view) }
export function getCodexUse($: EngineInterface) { return read($, useView) }
function publish($: EngineInterface) { return update($, view, () => [...active.values()].map(({ output: _, warned: __, backgroundTaskId: ___, ...guest }) => guest)) }
const running = () => [...active.values()].some(guest => guest.endedAt === undefined)
function stopIdlePoll() {
  if (!running()) { poll?.cancel(); poll = undefined }
}

// Only the first shell word can invoke the wrapper. Quoted mentions are prose, not calls.
// Tokenize arguments without executing expansions; shell operators end the invocation.
export function recognize(command: string, base: string): { label: string; cwd?: string } | undefined {
  const first = /^\s*([^\s'"`;|&<>]+)\s+(review|adversarial-review|task)(?=\s|$)/.exec(command)
  if (!first || !/(^|\/)bin\/codex$/.test(first[1]!)) return undefined
  const args: string[] = []
  let word = '', quote = '', started = false
  const rest = command.slice(first[0].length)
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!
    if (quote) {
      if (c === quote) quote = ''
      else if (c === '\\' && quote === '"' && /["\\$`]/.test(rest[i + 1] ?? '')) word += rest[++i]
      else word += c
      continue
    }
    if (';|&<>\n'.includes(c)) break
    if (c === "'" || c === '"') { quote = c; started = true }
    else if (c === '\\') { word += rest[++i] ?? ''; started = true }
    else if (/\s/.test(c)) { if (started) args.push(word); word = ''; started = false }
    else { word += c; started = true }
  }
  if (quote) return undefined
  if (started) args.push(word)
  const at = args.indexOf('--cwd')
  const cwd = at >= 0 ? args[at + 1] : args.find(arg => arg.startsWith('--cwd='))?.slice(6)
  const label = first[2] === 'task' && args.includes('--resume-last') ? 'resume' : first[2]!
  if (!cwd || cwd.startsWith('--')) return { label }
  // A caller's cwd comes from the hook's session.cwd(), before the poll leaves its dispatch.
  const parts: string[] = []
  for (const part of (cwd.startsWith('/') ? cwd : `${base}/${cwd}`).split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }

  return { label, cwd: '/' + parts.join('/') }
}

function lines(text: string): Record<string, any>[] {
  // A live file can end halfway through even valid JSON; only newline-terminated records are complete.
  return text.split('\n').slice(0, -1).flatMap(line => {
    try { const row = JSON.parse(line); return row && typeof row === 'object' ? [row] : [] } catch { return [] }
  })
}

export function parseActivity(text: string): { activity?: string; percent?: number } {
  let activity: string | undefined, percent: number | undefined
  for (const row of lines(text)) {
    const p = row.payload
    if (!p || typeof p !== 'object') continue
    if (row.type === 'event_msg' && p.type === 'token_count') {
      const used = p.rate_limits?.primary?.used_percent
      if (typeof used === 'number' && Number.isFinite(used)) percent = Math.round(used)
    }
    if (row.type === 'event_msg' && p.type === 'agent_reasoning' || row.type === 'response_item' && p.type === 'reasoning') activity = 'thinking'
    if (row.type === 'event_msg' && p.type === 'agent_message' || row.type === 'response_item' && p.type === 'message' && p.role === 'assistant') activity = 'writing'
    if (row.type === 'response_item' && ['function_call', 'custom_tool_call'].includes(p.type)) {
      if (['exec_command', 'shell', 'shell_command', 'write_stdin'].includes(p.name)) activity = 'running a command'
      if (['apply_patch', 'write_file', 'create_file', 'edit_file'].includes(p.name)) activity = 'editing'
    }
  }

  return { ...(activity !== undefined && { activity }), ...(percent !== undefined && { percent }) }
}

const thousands = (text: string) => (text.endsWith('K') ? Number(text.slice(0, -1)) * 1000 : Number(text))

function usage(text: string): { percent?: number; week?: number; activity: 'done' | 'failed'; tokens?: { in: number; cr: number } } | undefined {
  const last = text.split('\n').filter(line => line.startsWith('codex usage:')).at(-1)
  if (!last) return undefined
  const percent = /5h\s+(\d+(?:\.\d+)?)%/.exec(last)?.[1]
  const week = /week\s+(\d+(?:\.\d+)?)%/.exec(last)?.[1]

  const exit = / · exit (\d+)\s*$/.exec(last)?.[1]
  // The line gives only the total and the cached part, so the rest is the uncached input and the output together.
  const counts = /(\d+K?) tokens \((\d+K?) cached\)/.exec(last)
  const [total, cached] = counts ? [thousands(counts[1]!), thousands(counts[2]!)] : []

  return { activity: exit !== undefined && Number(exit) !== 0 ? 'failed' : 'done', ...(percent !== undefined && { percent: Math.round(Number(percent)) }), ...(week !== undefined && { week: Math.round(Number(week)) }), ...(total !== undefined && cached !== undefined && { tokens: { in: Math.max(0, total - cached), cr: cached } }) }
}

async function command($: EngineInterface, argv: string[]) {
  const result = await $.process.run(argv)
  if (result.exitCode !== 0) throw new Error(`${argv[0]} could not read ${argv.at(-1)}`)

  return result.stdout
}
function tail($: EngineInterface, path: string) { return command($, ['tail', '-n', '200', path]) }
function warn($: EngineInterface, guest: Running, err: unknown) {
  if (guest.warned) return
  guest.warned = true
  $.ui.log(`Codex ${guest.label}: ${err instanceof Error ? err.message : String(err)}`)
}

async function findLog($: EngineInterface, guest: Running) {
  home ??= command($, ['printenv', 'HOME']).then(text => text.trim())
  const root = await home
  const now = await $.clock.now()
  const candidates: { path: string; mtimeMs: number }[] = []
  let sessionId: string | undefined
  if (guest.label === 'resume') {
    const git = await $.process.run(['git', '-C', guest.cwd!, 'rev-parse', '--absolute-git-dir']).catch(() => undefined)
    if (!git || git.exitCode !== 0) return undefined
    sessionId = (await $.fs.read(`${git.stdout.trim()}/codex-task-session`).catch(() => '')).trim()
    if (!sessionId) return undefined
    // Codex names each log rollout-<time>-<session id>.jsonl, so the name alone picks the candidates.
    const folders = [`${root}/.codex/sessions`]
    while (folders.length) {
      const dir = folders.pop()!
      for (const entry of await $.fs.list(dir).catch(() => [])) {
        if (entry.isLink) continue
        if (entry.kind === 'dir') folders.push(`${dir}/${entry.name}`)
        else if (entry.kind === 'file' && entry.name.endsWith('.jsonl') && entry.name.includes(sessionId)) candidates.push({ path: `${dir}/${entry.name}`, mtimeMs: entry.mtimeMs })
      }
    }
  } else {
    for (const offset of [0, 1]) {
      const date = new Date(now)
      date.setDate(date.getDate() - offset)
      const dir = `${root}/.codex/sessions/${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`
      candidates.push(...(await $.fs.list(dir).catch(() => [])).filter(entry => entry.kind === 'file' && entry.name.endsWith('.jsonl') && entry.mtimeMs >= guest.startedAt).map(entry => ({ path: `${dir}/${entry.name}`, mtimeMs: entry.mtimeMs })))
    }
  }
  // shortcut: concurrent calls with the same cwd cannot be distinguished by the wrapper's log metadata.
  for (const candidate of candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
    try {
      const meta = lines(await command($, ['head', '-n', '1', candidate.path]))[0]
      if (meta?.type !== 'session_meta' || meta.payload?.cwd !== guest.cwd || sessionId && meta.payload?.id !== sessionId) continue
      const text = await tail($, candidate.path)
      // Review parent logs contain no counts; the child log holds the work and usage.
      if (!lines(text).some(row => row.type === 'event_msg' && row.payload?.type === 'token_count')) continue

      return { path: candidate.path, text }
    } catch (err) { warn($, guest, err) }
  }
  return undefined
}

async function finish($: EngineInterface, guest: Running, activity: 'done' | 'failed' | 'stopped', final?: { percent?: number; week?: number; tokens?: { in: number; cr: number } }) {
  if (active.get(guest.id) !== guest || guest.endedAt !== undefined) return
  // Only a task writes the holder's code, and a resume's line covers its whole session.
  if (final?.tokens && ['task', 'resume'].includes(guest.label)) await creditCodex($, guest.parentId, final.tokens).catch(err => $.ui.log(`run log: Codex tokens not credited: ${err instanceof Error ? err.message : String(err)}`))
  guest.activity = activity
  // Completion without an authoritative usage line is unknown, even after a successful live poll.
  guest.percent = final?.percent
  guest.endedAt = await $.clock.now()
  // The use outlives the guest's linger, and the last usage line is the plan's latest reading.
  await update($, useView, use => (final?.percent === undefined && final?.week === undefined) || (use.readAt ?? -1) > guest.endedAt! ? use : { ...use, ...(final.percent !== undefined && { five: final.percent }), ...(final.week !== undefined && { week: final.week }), readAt: guest.endedAt })
  await publish($)
  stopIdlePoll()
  $.clock.after(SUBAGENT_LINGER_MS, async () => {
    if (active.get(guest.id) !== guest) return
    active.delete(guest.id)
    await publish($)
  })
}

async function tick($: EngineInterface) {
  if (polling || !running() || holding()) return
  polling = true
  try {
    for (const guest of [...active.values()]) {
      if (guest.endedAt !== undefined) continue
      try {
        if (guest.output) {
          const final = usage(await tail($, guest.output))
          if (final) { await finish($, guest, final.activity, final); continue }
        }
        if (!guest.cwd) continue
        const bound = guest.log ? { path: guest.log, text: await tail($, guest.log) } : await findLog($, guest)
        // A foreground completion or roster tick may have removed this call during I/O.
        if (!bound || active.get(guest.id) !== guest || guest.endedAt !== undefined) continue
        guest.log = bound.path
        Object.assign(guest, parseActivity(bound.text))
        await publish($)
      } catch (err) { warn($, guest, err) }
    }
  } finally { polling = false; stopIdlePoll() }
}

// Called explicitly by the roster timer: timer writes do not reach this mod's own state.set hooks.
export async function dropCodexLeavers($: EngineInterface, team: Team) {
  let changed = false
  for (const guest of active.values()) {
    const parent = team.agents[guest.parentId]
    if (!parent || parent.left || ENDED.has(parent.status)) { active.delete(guest.id); changed = true }
  }
  if (changed) { await publish($); stopIdlePoll() }
}

// A new module cannot reattach to old Bash calls, so discard a previous load's drawing.
export async function startCodex($: EngineInterface) {
  active.clear()
  stopIdlePoll()
  await publish($)
}

// Turns an ask into an allow for the two read-only subcommands, called by the plugin's own path with nothing that lets a shell run anything else. Any other verdict, a deny included, stands.
export function allowReadOnlyCodex(verdict: ToolCheckResult, command: string, root: string, enabled: boolean): ToolCheckResult {
  const rest = command.startsWith(`${root}/bin/codex `) ? command.slice(root.length + 11) : ''
  const readOnly = /^(review|adversarial-review)([ \t][^;|&<>$`()\\\n]*)?$/.test(rest)

  return verdict.decision === 'ask' && enabled && readOnly ? { decision: 'allow' } : verdict
}

export function registerCodex(on: On) {
  on('tool.check', { tool: 'Bash' }, async ($, e, next) => {
    const verdict = await next(e)
    const command = (e.input as { command?: unknown }).command
    // Only a command naming the wrapper reads the config.
    if (verdict.decision !== 'ask' || typeof command !== 'string' || !command.startsWith(`${$.plugin.root}/bin/codex `)) return verdict

    return allowReadOnlyCodex(verdict, command, $.plugin.root, (await loadConfig($)).review.codex)
  })
  on('state.set', { plugin: 'village', key: 'model' }, async ($, e, next) => {
    const result = await next(e)
    await dropCodexLeavers($, e.value as Team)

    return result
  })
  on('tool.call', { tool: 'Bash' }, trackCodex)
  // The stop tool inputs are not listed in the types.
  on('tool.call', { tool: /^(TaskStop|KillShell)$/ }, async ($, e, next) => {
    const result = await next(e)
    if (result.deny !== undefined || result.isError) return result
    const { task_id, shell_id } = e as unknown as { task_id?: unknown; shell_id?: unknown }
    const taskId = task_id ?? shell_id
    if (typeof taskId === 'string') {
      for (const guest of active.values()) {
        if (guest.backgroundTaskId === taskId) await finish($, guest, 'stopped')
      }
    }

    return result
  })
}

export async function physicalCwd($: EngineInterface, cwd: string) {
  return (await $.fs.stat(cwd, { resolve: true }).catch(() => undefined))?.realPath ?? cwd
}

async function trackCodex($: EngineInterface, e: Extract<ToolCallInput, { tool: 'Bash' }>, next: (e: Extract<ToolCallInput, { tool: 'Bash' }>) => Promise<ToolCallResult>) {
  // Avoid even reading cwd for unrelated Bash calls.
  if (!recognize(e.command, '/')) return next(e)
  const caller = e.agentId ?? LEAD
  const parent = (await getModel($)).agents[caller]
  // shortcut: callers that are subagents have no village seat; add guest nesting here when needed.
  if (!parent || parent.kind === 'subagent' || parent.left || ENDED.has(parent.status)) return next(e)
  const match = recognize(e.command, await $.session.cwd())!
  if (match.cwd) match.cwd = await physicalCwd($, match.cwd)
  const guest: Running = { ...match, id: e.tool_use_id, parentId: caller, activity: 'starting', startedAt: await $.clock.now() }
  active.set(guest.id, guest)
  await publish($)
  poll ??= $.clock.every(2000, () => tick($))
  const result = await continueCall(() => next(e), () => finish($, guest, 'failed'))
  // A call the permission check refused never ran, so it is not part of the run.
  if (!result.deny) {
    const runStart = (await getModel($)).run?.start ?? 0
    await update($, useView, use => ({ ...use, calls: [...use.calls.filter(call => call.at >= runStart), { at: guest.startedAt, label: guest.label }] }))
  }
  if (active.get(guest.id) !== guest) return result
  const out = result.result as { stdout?: string; backgroundTaskId?: string; interrupted?: boolean; exitCode?: number } | undefined
  const failed = !!(result.deny || result.isError || out?.interrupted || out?.exitCode)
  if (out?.backgroundTaskId) {
    guest.backgroundTaskId = out.backgroundTaskId
    guest.output = /(?:"([^"\n]+\.output)"|'([^'\n]+\.output)'|(\/[^\s<>"']+\.output))/.exec(result.text ?? '')?.slice(1).find(Boolean)
    if (!guest.output) await finish($, guest, 'done')
  } else {
    let final = usage(out?.stdout ?? '')
    if (!final) {
      const path = /(?:"(\/[^"\n]+\.txt)"|'(\/[^'\n]+\.txt)'|(\/[^\s<>"'`]+\.txt)(?=$|[\s<>"'`]))/.exec(result.text ?? '')?.slice(1).find(Boolean)
      if (path && await $.fs.exists(path).catch(() => false)) {
        try { final = usage(await tail($, path)) }
        catch (err) { warn($, guest, err) }
      }
    }
    await finish($, guest, failed || final?.activity === 'failed' ? 'failed' : 'done', final)
  }

  return result
}

// Keep the Bash exception intact, including when status recording itself fails.
export async function continueCall<T>(next: () => Promise<T>, failed: () => Promise<void>): Promise<T> {
  try { return await next() }
  catch (err) {
    await failed().catch(() => undefined)
    throw err
  }
}
