import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { Team } from '../types'
import { awaitsYou } from './villagers'
import { finishesBatch } from './model'
import { getModel } from './team'
import { currentView } from './view'

const frame = atom({ plugin: 'village', key: 'frame' } as const, 0)
const still = atom({ plugin: 'village', key: 'still' } as const, false)
const villagePlaced = atom({ plugin: 'village', key: 'villagePlaced' } as const, false)

// Well inside the engine's redraw cap of about 10 a second.
const FRAME_MS = 300
const BOW_FRAMES = 4
// Columns a new teammate still sits right of its seat, by the ticks it has left to arrive.
export const ARRIVAL_OFFSETS = [0, 1, 2, 4]
export const NOTES = ['•  ', ' • ', '  •', ' • ']
export const SPINNER = ['✻', '*', '+', '·']
export const SPARKLE = ['·  ˙   ⋆  ', ' ⋆   ·  ˙ ', '˙  ⋆   ·  ', '  ·  ˙  ⋆ ']

// A hash of the id gives each agent a fixed offset into the frames, so the villagers don't move in lockstep.
export const phaseOf = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0)

// Ticks each finished agent has left to bow live in state, because the village draws from a separate module scope.
const bows = atom({ plugin: 'village', key: 'bows' } as const, {} as Record<string, number>)
// Ticks each new teammate has left to slide into its seat.
const arrivals = atom({ plugin: 'village', key: 'arrivals' } as const, {} as Record<string, number>)
// Ticks a fresh lead has left to bow in. It is kept apart from `bows` so it never counts toward all the villagers bowing.
const welcome = atom({ plugin: 'village', key: 'welcome' } as const, 0)
const tickDown = (counts: Record<string, number>) => Object.fromEntries(Object.entries(counts).filter(([, left]) => left > 1).map(([id, left]) => [id, left - 1]))
let timer: { cancel: () => void } | undefined

// An agent is drawn bowing for its last BOW_FRAMES ticks, plus the frames its seat stays down after it bowed in a wave.
export const isBowing = (left: number | undefined, after = 0) => !!left && left <= BOW_FRAMES + after

// The simple view draws no motion, so it counts as still.
async function isStill($: EngineInterface) {
  return (await read($, still)) || (await currentView($)) === 'simple'
}

// What the village reads while drawing. Reading the frame is what redraws it on each tick, so a village drawing the roster reads none of it.
export async function motionView($: EngineInterface, roster = false) {
  if (roster) return { still: true, frame: 0, bowing: {} as Record<string, number>, arriving: {} as Record<string, number>, welcome: 0 }

  return { still: await isStill($), frame: await read($, frame), bowing: await read($, bows), arriving: await read($, arrivals), welcome: await read($, welcome) }
}

// An agent bows when a model change takes it from running to completed, or when it approves its shutdown.
export async function motionReact($: EngineInterface, prev: Team | undefined, next: Team) {
  // A teammate also bows when the lead verifies its task, and all the villagers bow when a batch finishes.
  const finished = !!prev && finishesBatch(prev, next)
  const done = Object.values(next.agents).filter(a => {
    const was = prev?.agents[a.id]
    if (finished) return a.kind !== 'subagent' && !a.left

    return (a.status === 'completed' && was?.status === 'running') || (a.shutdown && !was?.shutdown) || (a.checked && a.checked !== was?.checked)
  })
  // A finished batch gives all the villagers one longer bow that ends together, and the village starts each seat a frame later.
  const ticks = BOW_FRAMES + (finished ? done.length - 1 : 0)
  if (done.length) await update($, bows, b => ({ ...b, ...Object.fromEntries(done.map(a => [a.id, ticks])) }))
  // A teammate arrives when its kind becomes teammate, which a subagent promoted by its own spawn also does. A first write has no prev, so a reload slides nobody.
  const arrived = prev ? Object.values(next.agents).filter(a => a.kind === 'teammate' && prev.agents[a.id]?.kind !== 'teammate') : []
  if (arrived.length) await update($, arrivals, r => ({ ...r, ...Object.fromEntries(arrived.map(a => [a.id, ARRIVAL_OFFSETS.length - 1])) }))
  await startMotion($)
}

export async function startMotion($: EngineInterface) {
  const team = await getModel($)
  const moving =
    !(await isStill($)) &&
    (await read($, villagePlaced)) &&
    (Object.keys(await read($, bows)).length > 0 || (await read($, welcome)) > 0 || Object.keys(await read($, arrivals)).length > 0 || Object.values(team.agents).some(a => a.status === 'running' && !awaitsYou(team, a)))

  if (!moving) {
    timer?.cancel()
    timer = undefined
    await update($, bows, b => (Object.keys(b).length ? {} : b))
    await update($, arrivals, r => (Object.keys(r).length ? {} : r))
    await update($, welcome, n => (n ? 0 : n))
  } else if (!timer) {
    timer = $.clock.every(FRAME_MS, () => {
      void (async () => {
        await update($, bows, tickDown)
        await update($, arrivals, tickDown)
        await update($, welcome, n => Math.max(0, n - 1))
        await update($, frame, n => n + 1)
        await startMotion($)
      })()
    })
  }
}

// The lead bows in as a fresh lead once a hand-over's compaction has landed.
export async function welcomeLead($: EngineInterface) {
  await update($, welcome, () => BOW_FRAMES)
  await startMotion($)
}

export function registerMotion(on: On) {
  on('state.set', { plugin: 'village' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.key === 'model') await motionReact($, e.previous as Team | undefined, e.value as Team)
    else if (e.key !== 'frame' && e.key !== 'bows' && e.key !== 'arrivals' && e.key !== 'welcome') await startMotion($)

    return ran
  })
}
