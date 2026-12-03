import type { EngineInterface } from 'claude-code'

import type { Agent, Team } from '../types'
import { awaitsYou, rosterRow, squares } from './villagers'
import { watch } from './commands'
import { fit, width as columnsOf } from './creatures'
import { ownerOf, statusWord } from './model'
import type { villagers } from './village'

type Ui = ReturnType<EngineInterface['ui']['resolve']>

const WORD = 12
const TOKENS = 8
const MODEL = 6
const MAX_NAME = 12
// The task keeps at least this many cells before a column is dropped for it.
const MIN_TASK = 10
// Enough for ` gone`, so the name gives up cells down to MIN_NAME before the gone mark is cut.
const GONE_ROOM = 5
const MIN_NAME = 4

export type Columns = { name: number; word: number; task: number; tokens: boolean; model: boolean }

// The widths of a row's columns in cols cells. As the pane narrows the model goes first, then the tokens, and then the name and state word shrink.
// The state word and the name always stay.
export function rosterColumns(cols: number, longest: number): Columns {
  const name = Math.min(MAX_NAME, Math.max(8, longest))
  const task = (c: Columns) => cols - (c.name + 1) - (c.word + 1) - (c.tokens ? TOKENS + 1 : 0) - (c.model ? MODEL + 1 : 0)
  let c: Columns = { name, word: WORD, task: 0, tokens: true, model: true }
  if (task(c) < MIN_TASK) c = { ...c, model: false }
  if (task(c) < MIN_TASK) c = { ...c, tokens: false }
  if (task(c) < MIN_TASK) c = { ...c, name: Math.min(c.name, 6), word: 10 }
  if (task(c) < GONE_ROOM) c = { ...c, name: Math.max(MIN_NAME, c.name - (GONE_ROOM - task(c))) }

  return { ...c, task: Math.max(0, task(c)) }
}

// A token count in 5 cells or fewer.
export function kilo(n: number): string {
  if (n < 1000) return String(n)
  if (n < 10_000) return `${(n / 1000).toFixed(1)}K`
  if (n < 1_000_000) return `${Math.round(n / 1000)}K`

  return `${(n / 1_000_000).toFixed(1)}M`
}

// The model's family name, since the full id is too wide for a column.
const family = (model: string | undefined) => (model ? (/opus|sonnet|haiku|fable/.exec(model)?.[0] ?? model) : '')

// Each open needs-you item on its own line, so a question is read without hunting for its agent.
export function needsLines({ Box, Text }: Ui, team: Team) {
  return team.needsYou.map(n => (
    <Box key={`need-${n.id}`}>
      <Text color="warning" wrap="truncate-end">{`! ${team.agents[n.agentId]?.name ?? n.agentId}: ${n.text.replace(/\s+/g, ' ')}`}</Text>
    </Box>
  ))
}

// One row per agent in seat order, subagents under their parent, and finished agents folded into a count.
export function roster($: EngineInterface, { Box, Text, Button }: Ui, team: Team, all: ReturnType<typeof villagers>, cols: number, creatures: readonly string[], extras: { tokens: Record<string, number>; quiet: Record<string, number> }) {
  // A teammate with a task still in progress keeps its row even once it has left or completed, so the board's gone mark isn't lost.
  const holds = (a: Agent) => Object.values(team.tasks).some(t => t.state === 'doing' && ownerOf(team, t.owner)?.id === a.id)
  const folds = (a: Agent) => a.kind === 'teammate' && a.status === 'completed' && !holds(a)
  // Rows keep the model's agent order, so a teammate that leaves holding a task stays in its seat.
  const members = Object.values(team.agents)
    .filter(a => a.kind !== 'subagent' && (!a.left || holds(a)) && !folds(a))
    .map(agent => ({ agent, subs: all.find(m => m.agent.id === agent.id)?.subs ?? [] }))
  const finished = Object.values(team.agents).filter(folds).length
  const label = (a: Agent) => (a.kind === 'lead' ? `• ${a.name}` : a.name)
  const { name: nameW, word: wordW, task: taskW, tokens: showTokens, model: showModel } = rosterColumns(cols, Math.max(0, ...members.map(m => columnsOf(label(m.agent)))))

  const line = (key: string, name: JSX.Element, word: string, wordColor: string | undefined, task: JSX.Element | string, tokens: JSX.Element | string, model: string) => (
    <Box key={key}>
      <Box width={nameW + 1}>{name}</Box>
      <Box width={wordW + 1}>
        <Text color={wordColor} wrap="truncate-end">{fit(word, wordW)}</Text>
      </Box>
      <Box width={taskW}>
        <Text wrap="truncate-end">{task}</Text>
      </Box>
      {showTokens && (
        <Box width={TOKENS + 1} justifyContent="flex-end">
          <Text wrap="truncate-end">{tokens}</Text>
        </Box>
      )}
      {showModel && (
        <Box width={MODEL + 1} paddingLeft={1}>
          <Text dimColor wrap="truncate-end">{model}</Text>
        </Box>
      )}
    </Box>
  )

  const rows = members.flatMap(({ agent, subs }) => {
    const color = creatures[agent.colour ?? 0]
    const minutes = extras.quiet[agent.id]
    const row = rosterRow(team, agent, { creatures, tokens: extras.tokens[agent.id] ?? extras.tokens[agent.name.toLowerCase()], quiet: minutes !== undefined })
    // The lead's squares sit in the tokens column, so its word reads its own state.
    const sq = agent.kind === 'lead' && team.leadRules && team.context !== undefined ? squares(team.context) : undefined
    const base = sq && row.word === sq.text ? statusWord(agent) : row.word
    const asking = awaitsYou(team, agent)
    const word = row.quiet ? `quiet ${minutes}m` : asking && !agent.question ? '! needs you' : base
    const wordColor = row.quiet || asking ? 'warning' : row.color
    // The subject gives way first, then `try n` shortens to `×n`, and only if even that can't sit beside `gone` is it dropped.
    const room = taskW - (row.orphan ? ' gone'.length : 0)
    const tryMark = row.tries ? (` try ${row.tries}`.length <= room ? ` try ${row.tries}` : ` ×${row.tries}`) : ''
    const tries = row.orphan && tryMark.length > room ? '' : tryMark
    const marks = tries + (row.orphan ? ' gone' : '')
    const subject = fit(row.task ?? '', Math.max(0, taskW - marks.length - 1))
    const task = (
      <Text wrap="truncate-end">
        {subject}
        {tries ? <Text color="warning">{tries}</Text> : null}
        {row.orphan ? <Text color="error"> gone</Text> : null}
      </Text>
    )
    const figure = sq ? <Text color={sq.color}>{sq.text}</Text> : row.tokens === undefined ? '' : kilo(row.tokens)
    const name = (
      <Button key={agent.id} plain onPress={() => void watch($, agent.id)}>
        <Text bold color={row.gone ? 'inactive' : color} wrap="truncate-end">{fit(label(agent), nameW)}</Text>
      </Button>
    )
    const kids = subs.map(sub => {
      const subName = (
        <Button key={sub.id} plain onPress={() => void watch($, sub.id)}>
          <Text color={color} wrap="truncate-end">{fit(`└ ${sub.name}`, nameW)}</Text>
        </Button>
      )

      return line(`sub-${sub.id}`, subName, statusWord(sub), undefined, <Text dimColor>{sub.purpose ?? ''}</Text>, '', '')
    })

    return [line(`row-${agent.id}`, name, word, wordColor, task, figure, family(agent.model)), ...kids]
  })

  return (
    <Box flexDirection="column">
      {rows}
      {finished > 0 && <Text dimColor>{`  +${finished} done`}</Text>}
    </Box>
  )
}
