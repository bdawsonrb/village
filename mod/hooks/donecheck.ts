import type { EngineInterface, On } from 'claude-code'

import type { Gate } from '../types'
import { IMPLEMENTERS } from './agents'
import { getConfig } from './config'
import { getModel, setActivity } from './team'

const DEFAULT_TIMEOUT_MS = 300_000
const MAX_TIMEOUT_MS = 600_000
const TAIL_LINES = 20
const TAIL_CHARS = 2000
const TIMED_OUT = /timed? ?out|timeout|still running/i

export const OFF_LINE = 'done-check off: no gates configured'

const tail = (text: string) => text.trim().split('\n').slice(-TAIL_LINES).join('\n').slice(-TAIL_CHARS)

export const skipNote = (name: string) => `done-check skipped: no worktree known for ${name}`

export function gateNote(gate: Gate, outcome: 'failed' | 'timed out' | 'did not run', detail: string): string {
  const lines = [`Done-check: gate ${outcome}: ${gate.name} (${gate.argv.join(' ')}). This is a note, the task stays completed.`]
  if (detail.trim()) lines.push(tail(detail))
  if (gate.fix) lines.push(`Fix: ${gate.fix}`)

  return lines.join('\n')
}

const dirOf = (file: string) => file.slice(0, Math.max(file.lastIndexOf('/'), 1))

// An implementer makes its own worktree, so no spawn event names it. We take it from the newest file the agent edited that sits in a git repo.
async function worktreeOf($: EngineInterface, files: readonly string[]): Promise<string | undefined> {
  for (const file of [...files].reverse()) {
    const top = await $.process.run(['git', '-C', dirOf(file), 'rev-parse', '--show-toplevel']).catch(() => undefined)
    if (top && top.exitCode === 0 && top.stdout.trim()) return top.stdout.trim()
  }
}

async function runGate($: EngineInterface, gate: Gate, cwd: string): Promise<string | undefined> {
  const timeoutMs = Math.min(gate.timeoutMs ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
  try {
    const out = await $.process.run(gate.argv, { cwd, timeoutMs })

    return out.exitCode === 0 ? undefined : gateNote(gate, 'failed', out.stderr.trim() ? out.stderr : out.stdout)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)

    return TIMED_OUT.test(message) ? gateNote(gate, 'timed out', '') : gateNote(gate, 'did not run', message)
  }
}

export function registerDoneCheck(on: On) {
  const edited = new Map<string, string[]>()
  let offLogged = false

  on('tool.call', { tool: /^(Edit|Write|MultiEdit)$/ }, async ($, e, next) => {
    const ran = await next(e)
    const file = (e as { file_path?: unknown }).file_path
    if (e.agentId !== undefined && typeof file === 'string' && ran.deny === undefined && !ran.isError) edited.set(e.agentId, [...(edited.get(e.agentId) ?? []).filter(seen => dirOf(seen) !== dirOf(file)), file].slice(-20))

    return ran
  })

  on('tool.call', { tool: 'TaskUpdate' }, async ($, e, next) => {
    const ran = await next(e)
    const agentId = e.agentId
    if (agentId === undefined || e.status !== 'completed' || ran.deny !== undefined || ran.isError || !(ran.result as { success?: boolean }).success) return ran
    // Reviewers and scouts complete tasks too, and their gates would run in the wrong place.
    const info = (await $.agent.list()).find(a => a.id === agentId)
    if (!info || !IMPLEMENTERS.includes(info.type)) return ran
    const { gates } = await getConfig($)
    if (gates.length === 0) {
      if (!offLogged) $.ui.log(OFF_LINE)
      offLogged = true

      return ran
    }
    const files = edited.get(agentId) ?? []
    const cwd = await worktreeOf($, files)
    if (cwd === undefined) {
      const note = skipNote(info.name ?? agentId)
      $.ui.log(note)

      return { ...ran, context: [...(ran.context ?? []), note] }
    }
    const notes: string[] = []
    const before = (await getModel($)).agents[agentId]?.activity
    for (const gate of gates) {
      await setActivity($, agentId, `gate: ${gate.name}`)
      const note = await runGate($, gate, cwd)
      if (note) notes.push(note)
    }
    await setActivity($, agentId, before)
    if (notes.length === 0) return ran
    $.ui.log(`done-check: ${notes.length} of ${gates.length} gates need attention for ${agentId}`)

    return { ...ran, context: [...(ran.context ?? []), ...notes] }
  })
}
