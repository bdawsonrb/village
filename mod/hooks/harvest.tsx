import type { EngineInterface } from 'claude-code'

import type { Agent, CodexUse, Team } from '../types'
import { CODEX_LOOK, fit, width } from './creatures'
import { isAllDone, ownerOf } from './model'
import { runSummary } from './summary'
import { TREE_STEPS, runs, seedOf, tree } from './tree'

const MAX_CARDS = 4
const RUN_WIDTH = 30
// The frame takes 2 columns, so below this the list beside THE RUN would be too thin to be worth them.
const FRAME_MIN = 60
const GAUGE_CELLS = 10
const GAUGE_LABEL = 14
const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']

type Ui = ReturnType<EngineInterface['ui']['resolve']>
type Done = { text: string; owner: string; agent?: Agent; pr?: number }
const prTag = (d: Done) => (d.pr === undefined ? '' : ` #${d.pr}`)
export type CodexCard = { colour: string; use: CodexUse }


export const runTasks = (team: Team) => Object.values(team.tasks).filter(t => team.run?.tasks.includes(t.id))

export const showsCard = (team: Team) => !!team.leadRules && team.run?.end !== undefined && isAllDone(team) && runTasks(team).length > 0

// The tree grows from the run's start and its task subjects, never from how many there are or how they went.
export const runTree = (team: Team, step = TREE_STEPS) => tree(seedOf(`${team.run!.start}\n${runTasks(team).map(t => t.subject).join('\n')}`), step)

// A tree's rows with the leaves in success and the rest dim.
export const drawTree = ({ Box, Text }: Ui, rows: string[]) =>
  rows.map(row => (
    <Box>
      {runs(row || ' ').map(run => (
        <Text color={run.leaf ? 'success' : undefined} dimColor={!run.leaf}>
          {run.text}
        </Text>
      ))}
    </Box>
  ))

// The calls Codex took in this run, as a count and the distinct labels in first-seen order. Nothing when it took none.
export function codexInRun(use: CodexUse, team: Team): { count: number; labels: string[] } | undefined {
  const calls = use.calls.filter(call => call.at >= (team.run?.start ?? Infinity) && call.at <= (team.run?.end ?? Infinity))

  return calls.length ? { count: calls.length, labels: [...new Set(calls.map(call => call.label))] } : undefined
}

// How many of the gauge's cells are lit for a percentage, and none while the percentage is unknown.
export const gaugeCells = (percent?: number) => (percent === undefined ? 0 : Math.min(GAUGE_CELLS, Math.max(0, Math.round((percent / 100) * GAUGE_CELLS))))

export const harvestLabel = (n: number) =>
  n === 1 ? 'first harvest ★' : `harvest no. ${n}${n === 10 || n === 25 || n === 50 || n % 100 === 0 ? ' ★' : ''}`

export function runFacts(team: Team) {
  const run = team.run!
  const owners = new Set<string>()
  const tasks = runTasks(team)
  for (const { owner } of tasks) {
    const agent = ownerOf(team, owner)
    if (owner && agent?.kind !== 'lead') owners.add(agent?.id ?? owner)
  }
  const minutes = Math.round(((run.end ?? run.start) - run.start) / 60_000)
  const n = tasks.length
  const retried = tasks.reduce((sum, t) => sum + (t.strikes ?? 0), 0)
  const checked = tasks.filter(t => !!t.verified?.evidence).length

  return {
    n,
    checked,
    number: run.number,
    time: minutes < 1 ? '<1 min' : `${minutes} min`,
    workers: owners.size,
    needed: run.needs === 0 ? 'never' : run.needs === 1 ? 'once' : `${run.needs} times`,
    retried,
    failed: run.failed,
    dropped: run.dropped,
    open: run.open ?? 0,
    spent: typeof run.cost === 'number' && typeof run.costStart === 'number' && run.cost >= run.costStart ? `$${(run.cost - run.costStart).toFixed(2)}` : undefined,
  }
}

export function summary(team: Team): string {
  const f = runFacts(team)
  const extra = (['failed', 'dropped', 'open'] as const).filter(k => f[k] > 0).map(k => `, ${k === 'open' ? 'still open' : k} ${f[k]}`)

  return `All done: ${f.checked} of ${f.n} checked, ${f.time}, ${f.workers} ${f.workers === 1 ? 'worker' : 'workers'}, asked you ${f.needed}${extra.join('')}`
}

export function harvest($: EngineInterface, ui: Ui, team: Team, cols: number, creatures: readonly string[], codex?: CodexCard) {
  const { Box, Text, Button } = ui
  const f = runFacts(team)
  const done: Done[] = runTasks(team).map(t => {
    const agent = ownerOf(team, t.owner)

    return { text: t.subject, owner: agent?.name ?? t.owner ?? 'nobody', agent, pr: t.pr }
  })
  const rows: [string, string | number][] = [
    ['tasks done', `${f.n} of ${f.n}`],
    ['time taken', f.time],
    ['workers used', f.workers],
    ['asked you', f.needed],
    ...(f.spent ? [['run cost', f.spent] as [string, string]] : []),
    ...(f.retried ? [['retried', f.retried] as [string, number]] : []),
    ...(f.failed ? [['failed', f.failed] as [string, number]] : []),
    ...(f.dropped ? [['dropped', f.dropped] as [string, number]] : []),
    ...(f.open ? [['still open', f.open] as [string, number]] : []),
  ]
  const shown = done.slice(0, MAX_CARDS)
  const framed = cols >= FRAME_MIN
  // The width inside the frame, which every row below is laid out in.
  const inner = framed ? cols - 2 : cols
  const checked = `${f.checked < f.n ? `${f.checked} of ${f.n}` : f.n === 1 ? '1' : f.n === 2 ? 'both' : `all ${WORDS[f.n] ?? f.n}`} checked  `
  const harvestNo = f.number ? harvestLabel(f.number) : ''
  // The label is dropped, not squeezed, when the row has no room for it.
  const harvestFits = !!harvestNo && width(checked) + width('copy summary') + 2 + width(harvestNo) <= inner
  const listWidth = inner - RUN_WIDTH
  const taggedWidth = Math.max(...shown.map(d => width(d.owner + prTag(d)) + (d.pr === undefined ? 0 : 1)), 0)
  // The tags show only when the owners and the tags fit together, so a tag never hides an owner.
  const tagsFit = listWidth >= 2 + taggedWidth
  const ownerWidth = tagsFit ? taggedWidth : Math.max(...shown.map(d => width(d.owner)), 0)
  // Subjects pad to one width so the owners line up in a column.
  const subjectWidth = Math.min(Math.max(...shown.map(d => width(d.text)), 0), listWidth - 3 - ownerWidth)
  // Show the subjects when the longest fits whole or 4 columns are left for a cut one. An empty column never shows.
  const subjectsFit = subjectWidth >= Math.min(4, Math.max(...shown.map(d => width(d.text)), 0)) && subjectWidth > 0
  const ownersFit = listWidth >= 2 + ownerWidth
  const guest = codex && codexInRun(codex.use, team)
  // A reading from before the run says nothing about the window now.
  const fresh = (codex?.use.readAt ?? -1) >= (team.run?.start ?? Infinity)
  const gauge = (label: string, percent?: number) => {
    const lit = gaugeCells(percent)

    return (
      <Text>
        <Text dimColor>{label.padEnd(Math.min(GAUGE_LABEL, Math.max(label.length + 1, inner - GAUGE_CELLS - 5)))}</Text>
        <Text color={codex!.colour}>{'■'.repeat(lit)}</Text>
        <Text dimColor>{'■'.repeat(GAUGE_CELLS - lit)}</Text>
        <Text bold color={percent !== undefined && percent >= 95 ? 'error' : percent !== undefined && percent >= 80 ? 'warning' : undefined}>{` ${percent === undefined ? '?' : `${percent}%`}`}</Text>
      </Text>
    )
  }
  const padded = (text: string) => {
    const cut = fit(text, subjectWidth)

    return cut + ' '.repeat(Math.max(0, subjectWidth - width(cut)))
  }

  return (
    <Box flexDirection="column" width={cols} borderStyle={framed ? 'round' : undefined} borderColor="success">
      <Box justifyContent="space-between" width={inner}>
        <Text bold>{`• Harvest home · ${f.n} of ${f.n}`}</Text>
        <Text color="success">{'■'.repeat(10)}</Text>
      </Box>
      <Box justifyContent="space-between" width={inner}>
        <Box>
          <Text dimColor>{checked}</Text>
          <Button key="copy-summary" onPress={press => void $.ui.copy({ text: runSummary(team, team.run?.cost), surface: press.surface })}>
            copy summary
          </Button>
        </Box>
        {harvestFits && <Text dimColor>{harvestNo}</Text>}
      </Box>
      <Box>
        {ownersFit && (
          <Box flexDirection="column" width={listWidth}>
            <Text bold color="success">{`DONE ${f.n}`}</Text>
            {shown.map(d => (
              <Text wrap="truncate-end">
                ✓ {subjectsFit && padded(d.text) + ' '}
                <Text color={d.agent && creatures[d.agent.colour ?? 0]}>{d.owner}</Text>
                {tagsFit && d.pr !== undefined && <Text dimColor>{prTag(d)}</Text>}
              </Text>
            ))}
            {done.length > MAX_CARDS && <Text dimColor>{`+${done.length - MAX_CARDS} more`}</Text>}
          </Box>
        )}
        <Box flexDirection="column" width={Math.min(RUN_WIDTH, inner)}>
          <Text bold dimColor>THE RUN</Text>
          {rows.map(([label, value]) => (
            <Box>
              <Box width={14}>
                <Text dimColor>{label}</Text>
              </Box>
              <Text bold>{String(value)}</Text>
            </Box>
          ))}
        </Box>
      </Box>
      {guest && (
        <Box marginTop={1}>
          {ownersFit ? (
            <Box flexDirection="column" width={listWidth}>
              <Text wrap="truncate-end">
                <Text color={codex!.colour}>{CODEX_LOOK.rows[0]}</Text>
                {' '}<Text bold color={codex!.colour}>Codex</Text>{' guest'}
              </Text>
              <Text wrap="truncate-end">
                <Text color={codex!.colour}>{CODEX_LOOK.rows[1]}</Text>
                <Text dimColor>{' ' + fit(`${guest.count} · ${guest.labels.join(', ')}`, listWidth - 5)}</Text>
              </Text>
            </Box>
          ) : null}
          <Box flexDirection="column" width={Math.min(RUN_WIDTH, inner)}>
            {gauge('5h use', fresh ? codex!.use.five : undefined)}
            {gauge('week use', fresh ? codex!.use.week : undefined)}
          </Box>
        </Box>
      )}
    </Box>
  )
}
