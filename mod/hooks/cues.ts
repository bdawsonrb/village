import { atom, read } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { NeedsYou, Team } from '../types'
import { ticker } from './band'
import { fit } from './creatures'
import { showsCard } from './harvest'
import { finishesBatch } from './model'
import { holding } from './scene'
import { ALL_DONE, NEEDS_YOU } from './tones'

const muted = atom({ plugin: 'village', key: 'muted' } as const, false)
const sound = atom({ plugin: 'village', key: 'sound' } as const, false)

let loggedNotify = false

// Log rows reach Remote Control, so the item's text is cut to this many columns.
const ITEM_COLUMNS = 60

// The first new item names what is waiting, and a count says how many more arrived in the same write.
export function itemText(team: Team, news: NeedsYou[]) {
  if (!news.length) return ''
  const first = news[0]!
  const name = team.agents[first.agentId]?.name ?? first.agentId
  const body = first.text.replace(/\s+/g, ' ')
  const text = body ? `${name}: ${body}` : name

  return `${fit(text, ITEM_COLUMNS)}${news.length > 1 ? ` +${news.length - 1}` : ''}`
}

// No previous value means a first write, not a change, so a reload stays silent. A dev scene's canned data raises no cue.
export async function cueReact($: EngineInterface, before: Team | undefined, after: Team) {
  if (!before || holding()) return
  const isMuted = (await read($, muted)) || (await $.env.get('VILLAGE_MUTE')) === '1'

  const known = new Set(before.needsYou.map(n => n.id))
  // A team-idle item raised again before the team was busy is the same rest, as teammates' last messages wake the lead.
  const isNews = (n: NeedsYou) => !known.has(n.id) && !(n.kind === 'idle' && before.rested && after.rested)
  // We don't await the push, so a slow Notification hook can't hold up the tone or the team hooks.
  const news = after.needsYou.filter(isNews)
  if (!isMuted)
    for (const item of news)
      void $.ui.notify(item.text, { title: 'Village needs you' }).then(
        sent => {
          if (!loggedNotify) $.ui.log(`notify ${JSON.stringify(sent)}`)
          loggedNotify = true
        },
        err => {
          if (!loggedNotify) $.ui.log(`notify failed: ${err}`)
          loggedNotify = true
        },
      )
  const cue = news.length ? { name: 'NEEDS_YOU', clip: NEEDS_YOU } : finishesBatch(before, after) && { name: 'ALL_DONE', clip: ALL_DONE }
  if (!cue) return

  // The band isn't drawn on remote surfaces but log rows are, so the line carries the band's text. Mute silences sound, not status.
  const status = ticker(after, true, 1000)
    .map(s => s.text)
    .join('')
  // The harvest summary already logs a line when a ruled run ends.
  const logStatus = (prefix: string) => {
    if (cue.name === 'ALL_DONE' && showsCard(after)) return
    const item = itemText(after, news)
    // The item comes before the status, whose last message can run long and push it off a phone row.
    $.ui.log(`${prefix}${cue.name}${item ? ` · ${item}` : ''} · ${status}`)
  }
  if (isMuted || !(await read($, sound))) return logStatus('')
  // A sound that can't play must not break the team hooks that wrote the model.
  await $.audio.play(cue.clip).then(
    () => logStatus('played '),
    err => logStatus(`failed (${err}) `),
  )
}

export function registerCues(on: On) {
  on('state.set', { plugin: 'village', key: 'model' }, async ($, e, next) => {
    const ran = await next(e)
    await cueReact($, e.previous as Team | undefined, e.value as Team)

    return ran
  })
}
