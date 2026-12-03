import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { VillageConfig, Gate, ViewMode } from '../types'

export const CONFIG_PATH = '.claude/village.json'
export const LOCAL_PATH = '.claude/village.local.json'
export const VIEWS: readonly ViewMode[] = ['full', 'compact', 'simple']
const LEAD_DEFAULTS = { meetings: true, lean: { reads: 3, reportLines: 8 }, contract: true, strikes: true }
const PROTECT = ['main', 'master']
export const MODEL_PRESETS = ['standard', 'haiku-first', 'custom']
const MODEL_NAMES = ['fable', 'opus', 'sonnet', 'haiku']
// The model every agent runs on, or undefined for a preset.
export const oneModel = (models: string) => (MODEL_PRESETS.includes(models) ? undefined : models)
export const DEFAULTS: VillageConfig = {
  ...LEAD_DEFAULTS,
  state: 'local',
  review: { codex: false, bots: [] },
  unattended: 'off',
  safety: { protect: [...PROTECT] },
  merge: 'user',
  models: 'standard',
  prs: 'ask',
  approvals: 'dialog',
  gates: [],
  council: false,
  view: 'full',
}
const STANDING_SEATS = {
  architect: 'What the code and its APIs allow, what the proposal would break, and what it costs to keep',
  simplifier: 'The smallest form that does the job, what already covers the need, and what to delete',
  'user advocate': "The user's day-to-day use: what they see, when they are away, and when they come back",
}

const villageConfig = atom({ plugin: 'village', key: 'villageConfig' } as const, DEFAULTS)
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
// The local file keeps the committed values where it is wrong, so its log lines say so.
const keptNote = (file: string) => (file === LOCAL_PATH ? 'keeping the committed values' : 'using the defaults')

// A missing or wrong value takes its value from base. The local file is read with the committed config as its base.
function leadPart(raw: unknown, file: string, log: (line: string) => void, base: VillageConfig): Pick<VillageConfig, 'meetings' | 'lean' | 'contract' | 'strikes'> {
  const fallback = { meetings: base.meetings, lean: base.lean, contract: base.contract, strikes: base.strikes }
  const section = (raw as { lead?: unknown } | null)?.lead
  if (section === undefined) return fallback
  if (!isObject(section)) {
    log(`${file}: lead must be an object, ${keptNote(file)}`)

    return fallback
  }
  const flag = (key: 'meetings' | 'contract' | 'strikes') => {
    const value = section[key]
    if (value === undefined) return fallback[key]
    if (typeof value === 'boolean') return value
    log(`${file}: lead.${key} must be true or false, using ${fallback[key]}`)

    return fallback[key]
  }
  const count = (lean: Record<string, unknown>, key: 'reads' | 'reportLines') => {
    const value = lean[key]
    if (value === undefined) return fallback.lean[key]
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value
    log(`${file}: lead.lean.${key} must be a whole number of 0 or more, using ${fallback.lean[key]}`)

    return fallback.lean[key]
  }
  const meetings = flag('meetings')
  const contract = flag('contract')
  const strikes = flag('strikes')
  const rawLean = section.lean
  let lean = fallback.lean
  if (rawLean === false) lean = { reads: 0, reportLines: 0 }
  else if (isObject(rawLean)) lean = { reads: count(rawLean, 'reads'), reportLines: count(rawLean, 'reportLines') }
  else if (rawLean !== undefined) log(`${file}: lead.lean must be an object or false, ${keptNote(file)}`)

  return { meetings, lean, contract, strikes }
}

function gateProblem(entry: unknown): string | undefined {
  if (!isObject(entry)) return 'must be an object'
  const { name, argv, fix, timeoutMs } = entry
  if (typeof name !== 'string' || name.length === 0) return 'needs a name'
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every(word => typeof word === 'string' && word.length > 0)) return 'argv must be a non-empty list of strings'
  if (fix !== undefined && typeof fix !== 'string') return 'fix must be text'
  if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs <= 0)) return 'timeoutMs must be a positive whole number'
}

function gatesPart(value: unknown, file: string, log: (line: string) => void, base: Gate[]): Gate[] {
  if (value === undefined) return base
  if (!Array.isArray(value)) {
    log(`${file}: gates must be a list, ${keptNote(file)}`)

    return base
  }
  const out: Gate[] = []
  value.forEach((entry, i) => {
    const why = gateProblem(entry)
    if (why) log(`${file}: gates[${i}] ${why}, dropping it`)
    else out.push(entry as Gate)
  })

  return out
}

function councilPart(value: unknown, file: string, log: (line: string) => void, base: VillageConfig['council']): VillageConfig['council'] {
  if (value === undefined) return base
  if (value === false) return false
  if (value === true || (isObject(value) && value.seats === undefined)) return { seats: { ...STANDING_SEATS } }
  if (!isObject(value)) {
    log(`${file}: council must be true, false or an object, ${keptNote(file)}`)

    return base
  }
  const seats = value.seats
  if (isObject(seats) && Object.keys(seats).length > 0 && Object.values(seats).every(argues => typeof argues === 'string')) return { seats: seats as Record<string, string> }
  log(`${file}: council.seats must map each seat to what it argues for, ${base ? keptNote(file) : 'using the standing seats'}`)

  return base || { seats: { ...STANDING_SEATS } }
}

// The new keys sit beside lead, so they are read whether or not lead is valid.
function topLevelPart(raw: unknown, file: string, log: (line: string) => void, base: VillageConfig): Pick<VillageConfig, 'state' | 'review' | 'unattended' | 'safety' | 'merge' | 'models' | 'prs' | 'approvals' | 'gates' | 'council' | 'view'> {
  const top: Record<string, unknown> = isObject(raw) ? raw : {}
  const choice = <T extends string>(value: unknown, key: string, options: readonly T[], fallback: T) => {
    if (value === undefined) return fallback
    if (options.includes(value as T)) return value as T
    log(`${file}: ${key} must be ${options.map(option => `"${option}"`).join(' or ')}, using ${fallback}`)

    return fallback
  }
  const bool = (value: unknown, key: string, fallback: boolean) => {
    if (value === undefined) return fallback
    if (typeof value === 'boolean') return value
    log(`${file}: ${key} must be true or false, using ${fallback}`)

    return fallback
  }
  const stringList = (value: unknown, key: string, fallback: string[], join: string) => {
    if (value === undefined) return fallback
    if (Array.isArray(value) && value.every(item => typeof item === 'string')) return value
    log(`${file}: ${key} must be a list of strings, using ${fallback.join(join) || 'none'}`)

    return fallback
  }
  // A bad models, merge, prs, approvals or unattended takes its safe value in either file, so a typo never widens what the lead may do.
  const state = choice(top.state, 'state', ['repo', 'local'], base.state)
  const unattended = top.unattended === undefined
    ? base.unattended
    : choice(top.unattended, 'unattended', ['integration-branch', 'off'], 'off')
  const merge = top.merge === undefined ? base.merge : choice(top.merge, 'merge', ['user', 'lead'], 'user')
  const prs = top.prs === undefined ? base.prs : choice(top.prs, 'prs', ['ask', 'auto'], 'ask')
  const approvals = top.approvals === undefined ? base.approvals : choice(top.approvals, 'approvals', ['dialog', 'rules'], 'dialog')
  let models = base.models
  if (top.models !== undefined) {
    if (typeof top.models === 'string' && (MODEL_PRESETS.includes(top.models) || MODEL_NAMES.includes(top.models) || /^claude-[a-z0-9]+([.-][a-z0-9]+)*$/.test(top.models))) models = top.models
    else {
      log(`${file}: models must be "standard", "haiku-first", "custom", one of ${MODEL_NAMES.join(', ')} or a claude-* model id, using standard`)
      models = 'standard'
    }
  }
  let review = base.review
  if (top.review !== undefined) {
    if (isObject(top.review)) review = { codex: bool(top.review.codex, 'review.codex', base.review.codex), bots: stringList(top.review.bots, 'review.bots', base.review.bots, ', ') }
    else log(`${file}: review must be an object, ${keptNote(file)}`)
  }
  let safety = base.safety
  if (top.safety === false) safety = false
  else if (isObject(top.safety)) safety = { protect: stringList(top.safety.protect, 'safety.protect', base.safety ? base.safety.protect : [...PROTECT], ' and ') }
  else if (top.safety !== undefined) log(`${file}: safety must be an object or false, ${keptNote(file)}`)

  const view = choice(top.view, 'view', VIEWS, base.view)

  return { state, review, unattended, safety, merge, models, prs, approvals, view, gates: gatesPart(top.gates, file, log, base.gates), council: councilPart(top.council, file, log, base.council) }
}

export function parseConfig(text: string | undefined, log: (line: string) => void, file = CONFIG_PATH, base = DEFAULTS): VillageConfig {
  if (text === undefined) return base
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    log(`${file} does not parse, ${keptNote(file)}`)

    return base
  }

  return { ...leadPart(raw, file, log, base), ...topLevelPart(raw, file, log, base) }
}

// The local file is read over the committed one, so a value it gets wrong falls back to the committed value, except models, merge, prs, approvals and unattended, which take their safe value.
export function parseConfigs(committed: string | undefined, local: string | undefined, log: (line: string) => void): VillageConfig {
  const base = parseConfig(committed, log)

  return parseConfig(local, log, LOCAL_PATH, base)
}

// Reads the project's files into the held config and returns it. A missing or unreadable file means the defaults.
export async function loadConfig($: EngineInterface): Promise<VillageConfig> {
  const readText = (path: string) => $.fs.read(path).catch(() => undefined)
  const config = parseConfigs(await readText(CONFIG_PATH), await readText(LOCAL_PATH), line => $.ui.log(line))
  await update($, villageConfig, () => config)

  return config
}

export function getConfig($: EngineInterface) {
  return read($, villageConfig)
}
