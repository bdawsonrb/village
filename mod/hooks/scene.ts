import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { ChannelTexts, ClosedMeeting, CodexGuest, CodexUse, SceneStep, Typed } from '../types'
import { SCENES } from './scenes'
import { emptyTeam } from './model'
import { welcomeLead } from './motion'
import { startTeam } from './team'

// The scene on show, with the step it stands at. While it is set, writes to the values a step holds are rewritten to the step's.
const scene = atom({ plugin: 'village', key: 'scene' } as const, null as { name: string; step: number; shown: SceneStep } | null)
const model = atom({ plugin: 'village', key: 'model' } as const, emptyTeam())
const closedMeetings = atom({ plugin: 'village', key: 'closedMeetings' } as const, [] as ClosedMeeting[])
const recap = atom({ plugin: 'village', key: 'recap' } as const, null as string | null)
const channelPosts = atom({ plugin: 'village', key: 'channelPosts' } as const, {} as Record<string, ChannelTexts>)
const codexGuests = atom({ plugin: 'village', key: 'codexGuests' } as const, [] as CodexGuest[])
const codexUse = atom({ plugin: 'village', key: 'codexUse' } as const, { calls: [] } as CodexUse)
const typed = atom({ plugin: 'village', key: 'typed' } as const, null as Typed | null)

// Timers check this flag rather than the state, so a timer's tick costs no extra read.
let isHolding = false
export const holding = () => isHolding

// The scene survives a reload in the state but the flag does not, so session start arms it again from the state.
export async function rearmScene($: EngineInterface) {
  isHolding = (await read($, scene)) !== null
}

async function show($: EngineInterface, name: string, step: number) {
  const shown = SCENES[name]![step]!
  // The scene is written first, so the hold rewrites the writes that follow to this step.
  await update($, scene, () => ({ name, step, shown }))
  isHolding = true
  await update($, model, () => shown.team)
  if (shown.closedMeetings) await update($, closedMeetings, () => shown.closedMeetings!)
  if (shown.recap !== undefined) await update($, recap, () => shown.recap)
  if (shown.channelPosts) await update($, channelPosts, () => shown.channelPosts!)
  if (shown.codexGuests) await update($, codexGuests, () => shown.codexGuests!)
  await update($, codexUse, () => shown.codexUse ?? { calls: [] })
  if (shown.welcome) await welcomeLead($)
}

async function release($: EngineInterface) {
  await update($, scene, () => null)
  isHolding = false
  await update($, model, () => emptyTeam())
  await update($, closedMeetings, () => [])
  await update($, recap, () => null)
  await update($, channelPosts, () => ({}))
  await update($, codexGuests, () => [])
  await update($, codexUse, () => ({ calls: [] }))
  await startTeam($)
  // The seed above brings back the real board, whose done tasks the digest would count as just finished.
  await update($, typed, since => since && { at: since.at, done: 0, strikes: 0, asked: 0 })
}

// `/village scene <name>`, `scene next` and `scene off`. It answers only with VILLAGE_DEV=1, and is an unknown subcommand otherwise.
export async function sceneCommand($: EngineInterface, args: string[]): Promise<{ text: string } | undefined> {
  if ((await $.env.get('VILLAGE_DEV')) !== '1') return undefined
  const [what = ''] = args
  if (what === 'off') {
    await release($)

    return { text: 'Scene off, live events resume.' }
  }
  if (what === 'next') {
    const held = await read($, scene)
    if (!held) return { text: 'No scene on.' }
    const step = held.step + 1
    if (step >= SCENES[held.name]!.length) return { text: `Scene ${held.name} has no step ${step + 1}.` }
    await show($, held.name, step)

    return { text: `Scene ${held.name}, step ${step + 1} of ${SCENES[held.name]!.length}.` }
  }
  if (!SCENES[what]) return { text: `Scenes: ${Object.keys(SCENES).join(', ')}.` }
  await show($, what, 0)

  return { text: `Scene ${what}, step 1 of ${SCENES[what]!.length}. Live events are held.` }
}

async function heldValue<T>($: EngineInterface, pick: (step: SceneStep) => T | undefined): Promise<T | undefined> {
  const held = await read($, scene)

  return held ? pick(held.shown) : undefined
}

// Registered ahead of every other state.set hook, so the village, cues and lead rules see the scene's value.
export function registerScene(on: On) {
  on('state.set', { plugin: 'village', key: 'model' }, async ($, e, next) => {
    const value = await heldValue($, step => step.team)

    return next(value === undefined ? e : { ...e, value })
  })
  on('state.set', { plugin: 'village', key: 'closedMeetings' }, async ($, e, next) => {
    const value = await heldValue($, step => step.closedMeetings)

    return next(value === undefined ? e : { ...e, value })
  })
  on('state.set', { plugin: 'village', key: 'recap' }, async ($, e, next) => {
    const value = await heldValue($, step => step.recap)

    return next(value === undefined ? e : { ...e, value })
  })
  on('state.set', { plugin: 'village', key: 'channelPosts' }, async ($, e, next) => {
    const value = await heldValue($, step => step.channelPosts)

    return next(value === undefined ? e : { ...e, value })
  })
  on('state.set', { plugin: 'village', key: 'codexGuests' }, async ($, e, next) => {
    const value = await heldValue($, step => step.codexGuests)

    return next(value === undefined ? e : { ...e, value })
  })
  on('state.set', { plugin: 'village', key: 'codexUse' }, async ($, e, next) => {
    const value = await heldValue($, step => step.codexUse)

    return next(value === undefined ? e : { ...e, value })
  })
}
