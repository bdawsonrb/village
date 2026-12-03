import { atom, read } from 'claude-code'
import type { On } from 'claude-code'

import type { Team } from '../types'
import { fit, width } from './creatures'
import { progress } from './model'
import { getModel } from './team'

const villagePlaced = atom({ plugin: 'village', key: 'villagePlaced' } as const, false)

export type Segment = { text: string; color?: string; dim?: boolean }

const BAR = 7

export function ticker(team: Team, isVillagePlaced: boolean, columns: number): Segment[] {
  const segments: Segment[] = []
  if (team.needsYou.length) segments.push({ text: `! ${team.needsYou.length} needs you `, color: 'warning' })

  const { done, total } = progress(team)
  if (total) {
    const filled = Math.floor((done / total) * BAR)
    segments.push({ text: `• [${'•'.repeat(filled)}${'·'.repeat(BAR - filled)}] ${done} of ${total}` })
  } else {
    const agents = Object.values(team.agents)
    const count = (status: string) => agents.filter(a => a.status === status).length
    segments.push({ text: `• ${count('running')} working · ${count('idle')} resting` })
  }
  if (!isVillagePlaced && team.teammates > 0) segments.push({ text: ' › /village to show the village', dim: true })
  const m = team.lastMessage
  segments.push({ text: ` › ${m ? `${m.from} → ${m.to}: ${m.text}` : '…'}` })

  // Cut from the end so the needs-you prefix and the counts survive a narrow band.
  let room = columns

  return segments.flatMap(s => {
    const text = fit(s.text, room)
    room -= width(text)

    return text ? [{ ...s, text }] : []
  })
}

export function registerBand(on: On) {
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const team = await getModel($)
    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box>
        {ticker(team, await read($, villagePlaced), e.props.bodyColumns).map((s, i) => (
          <Text key={String(i)} color={s.color} dimColor={s.dim} wrap="truncate-end">
            {s.text}
          </Text>
        ))}
      </Box>
    )
  })
}
