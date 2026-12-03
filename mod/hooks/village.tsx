import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { Agent, NeedsYou, Task, Team, Typed } from '../types'
import { BOARD, VILLAGE, openBoard, openVillage, registerCommandHooks, setPlaced, watch } from './commands'
import { awaitsYou, converse, handedIn, isGone, lookToward, mood, rosterRow } from './villagers'
import { meetingOf, openMeeting } from './channel'
import { meetingBody } from './meeting'
import { codexInRun, harvest, drawTree, runTree, showsCard } from './harvest'
import { CODEX_LOOK, ART, EYES, APPRENTICES, APPRENTICE_CELL, APPRENTICE_LINES, SPEECH, face, fit, fitWords, grow, happyEyes, layout, width as columnsOf } from './creatures'
import { ENDED, clock, isAllDone, isDone, ownerOf, progress, quietWord, risen, statusWord } from './model'
import { holding } from './scene'
import { ARRIVAL_OFFSETS, NOTES, SPARKLE, SPINNER, isBowing, motionView, phaseOf } from './motion'
import { getModel } from './team'
import { needsLines, roster } from './roster'
import { tokensByAgent } from './runlog'
import { currentView } from './view'
import { getQuiet } from './watchdog'
import { getCodexUse, getGuests } from './codex'
import type { Guest } from './codex'
import { codexColour, getPalette } from './theme'
import { TREE_STEPS, TREE_WIDTH } from './tree'

type Ui = ReturnType<EngineInterface['ui']['resolve']>
type Card = { text: string; owner?: Agent; gone?: boolean; reopened?: number; strikes?: number; moved?: boolean; evidence?: string }

function column({ Box, Text }: Ui, key: string, title: string, cards: Card[], width: number, max: number, creatures: readonly string[], color?: string) {
  const inner = Math.max(1, width - 3)

  return (
    <Box key={`col-${key}`} flexDirection="column" width={width}>
      <Text bold color={color} wrap="truncate-end">
        {fit(`${title} ${cards.length}`, width - 1)}
      </Text>
      {/* DONE is only a count here, and its list is on the Board tab. */}
      {(key === 'done' ? [] : cards.slice(0, max)).map(card => {
        // The mark's width is reserved, and the subject shrinks to 3 cells before the owner's name is cut.
        const tries = card.strikes ? ` try ${card.strikes + 1}` : ''
        const mark = (card.gone ? ' gone' : '') + (card.reopened ? ` ↺${card.reopened}` : '')
        const owner = card.owner ? fit(card.owner.name, Math.max(Math.floor(inner / 2), inner - tries.length - mark.length - 4)) : ''
        const subject = fit(card.text, Math.max(1, inner - tries.length - mark.length - (owner ? columnsOf(owner) + 1 : 0)))

        return (
          <Text wrap="truncate-end">
            {card.moved ? '▸' : '·'} {subject}
            {owner && <Text color={card.gone ? 'inactive' : creatures[card.owner?.colour ?? 0]}> {owner}</Text>}
            {tries && <Text color="warning">{tries}</Text>}
            {mark && <Text color={card.gone ? 'error' : undefined}>{mark}</Text>}
          </Text>
        )
      })}
      {key !== 'done' && cards.length > max && <Text dimColor>{`+${cards.length - max} more`}</Text>}
    </Box>
  )
}

// Rows kept for an open meeting under the villagers: its rule, question, two posts, the waiting line and the chips.
const MEETING_ROWS = 12

// Drawn over the notes row while the pointer is on a creature. It avoids ⋆, which the bow's sparkles use and tests count.
const HELLO = '˙ ✧ ·'
const GUEST_ACTIVITY: Record<string, string> = { thinking: 'think', 'running a command': 'run', editing: 'edit', writing: 'write', starting: 'start', done: 'done', failed: 'failed', stopped: 'stop' }

// Columns under which the village draws the simple view whatever the setting.
const NARROW = 28

// The button's label and the rule's last dash, with the space before it.
const BOARD_BUTTON = 'board'.length + 2

const typed = atom({ plugin: 'village', key: 'typed' } as const, null as Typed | null)

// What rose since the person last typed, or nothing.
export function digest(since: Typed | null): string {
  if (!since) return ''
  const parts = [
    since.done > 0 && `+${since.done} ✓`,
    since.strikes > 0 && `${since.strikes} strike${since.strikes > 1 ? 's' : ''}`,
    since.asked > 0 && `${since.asked} asked`,
  ].filter(Boolean)

  return parts.length ? `${parts.join(' ')} since ${clock(since.at)}` : ''
}

const TITLES = { todo: 'TO DO', needs: 'NEEDS YOU', doing: 'DOING', checking: 'CHECKING', done: 'DONE' } as const

// An empty column, and DONE, take only their title's width, up to an equal share, and the columns with cards share the rest.
function columnWidths(board: ReturnType<typeof columns>, keys: readonly (keyof typeof TITLES)[], cols: number) {
  const equal = Math.floor(cols / keys.length)
  const empty = Object.fromEntries(keys.filter(k => !board[k].length || k === 'done').map(k => [k, Math.min(equal, columnsOf(`${TITLES[k]} ${board[k].length}`) + 1)]))
  const used = Object.values(empty).reduce((n, w) => n + w, 0)
  const full = Math.floor((cols - used) / Math.max(1, keys.length - Object.keys(empty).length))

  return Object.fromEntries(keys.map(k => [k, empty[k] ?? Math.max(8, full)])) as Record<keyof typeof TITLES, number>
}

const titleColour = (key: keyof typeof TITLES, checking: string) => (key === 'needs' ? 'warning' : key === 'checking' ? checking : key === 'done' ? 'success' : undefined)

export function columns(team: Team): Record<'todo' | 'needs' | 'doing' | 'checking' | 'done', Card[]> {
  const tasks = (keep: (t: Task) => boolean) =>
    Object.values(team.tasks)
      .filter(keep)
      .map(t => {
        const owner = ownerOf(team, t.owner)

        return { text: t.subject, owner, gone: t.state === 'doing' && !!owner && isGone(owner), reopened: t.reopened, strikes: t.strikes, moved: team.moved === t.id, evidence: t.verified?.evidence }
      })

  return {
    todo: tasks(t => t.state === 'todo'),
    needs: team.needsYou.map((n: NeedsYou) => ({ text: n.text })),
    doing: tasks(t => t.state === 'doing'),
    checking: tasks(t => t.state === 'done' && !isDone(team, t)),
    done: tasks(t => isDone(team, t)),
  }
}

// The lead and teammates in order, each with the subagents under it.
export function villagers(team: Team) {
  const all = Object.values(team.agents)

  return all
    .filter(a => a.kind !== 'subagent' && !a.left)
    .map(agent => ({ agent, subs: all.filter(a => a.kind === 'subagent' && (a.parentId ?? 'lead') === agent.id) }))
}

export async function villageReact($: EngineInterface, prev: Team | undefined, next: Team) {
  if ((prev?.teammates ?? 0) === 0 && next.teammates > 0) await openVillage($)
  // A scene's team is canned, so its writes never count toward the digest.
  const add = risen(prev, next)
  if (!holding() && (add.done || add.strikes || add.asked)) {
    await update($, typed, since => since && { at: since.at, done: since.done + add.done, strikes: since.strikes + add.strikes, asked: since.asked + add.asked })
  }
}

const NO_TASKS = 'No tasks yet. They appear when the lead creates them.'

// One line per fact the mod can read, with a mark and a word so it reads without colour.
const setUp = (teams: boolean, tools: boolean, leadRules: boolean) => [
  teams ? '✓ agent teams on' : '✗ agent teams off. /village setup turns them on.',
  tools ? '✓ task tools on' : '✗ task tools off, so no tasks can appear.',
  leadRules ? '✓ lead rules on' : '✗ lead rules off. /village lead adds a CHECKING step.',
]

const BOARD_GROUPS = ['needs', 'doing', 'checking', 'todo', 'done'] as const

export function registerVillage(on: On) {
  registerCommandHooks(on)
  // The tool list is read once per load, since it only changes with the session's settings.
  let hasTaskTools: Promise<boolean> | undefined
  let teamsOn: Promise<boolean> | undefined

  on('state.set', { plugin: 'village', key: 'model' }, async ($, e, next) => {
    const ran = await next(e)
    await villageReact($, e.previous as Team | undefined, e.value as Team)

    return ran
  })

  on('ui.close', async ($, e, next) => {
    const ran = await next(e)
    if (e.id === VILLAGE) await setPlaced($, false)

    return ran
  })

  on('ui.render', { component: 'Pane', requestId: VILLAGE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const team = await getModel($)
    const { creatures, checking } = await getPalette($)
    const empty = Object.keys(team.tasks).length === 0 && team.needsYou.length === 0
    if (empty) teamsOn ??= $.env.get('CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS').then(v => v === '1')
    if (empty) hasTaskTools ??= $.tool.list().then(list => list.some(t => t.name === 'TaskCreate'), () => true)
    const { bodyColumns: cols, placement, scroll } = e.props as { bodyColumns: number; placement: 'dock' | 'inline'; scroll: { bodyRows: number } }
    const view = await currentView($)
    const simple = view === 'simple' || cols < NARROW
    const { still, frame, bowing, arriving, welcome } = await motionView($, simple)
    const board = columns(team)
    const { done, total } = progress(team)
    // The simple view has no columns to show how many cards sit in each, so its rule carries the counts.
    const counts = ([['doing', 'doing'], ['checking', 'checking'], ['todo', 'to do']] as const).filter(([k]) => board[k].length).map(([k, word]) => ` · ${word} ${board[k].length}`).join('')
    // The digest goes first when the rule is short of room, and it keeps at least one dash after it.
    const head = `─ ${done} of ${total} done${simple ? counts : ''}`
    const since = digest(await read($, typed))
    const withSince = `${head} · ${since} `
    const rule = since && columnsOf(withSince) < cols - BOARD_BUTTON - 1 ? withSince : `${head} `
    const keys = ['todo', 'needs', 'doing', ...(team.leadRules ? (['checking'] as const) : []), 'done'] as const
    const widths = columnWidths(board, keys, cols)
    const members = villagers(team)
    // The board fills the spare rows, so the meeting's rows come off the top before it is laid out.
    // The meeting is drawn within that allowance, and its posts give way before its decision does.
    const meetingView = await meetingBody($, ui, cols, true, MEETING_ROWS - 1)
    const codexUse = await getCodexUse($)
    const guestColor = await codexColour($)
    // The strip for Codex's part in the run is a blank row and two more, so the layout makes room for it.
    const codexCard = showsCard(team) && codexInRun(codexUse, team) ? { colour: guestColor, use: codexUse } : undefined
    const { scale, perRow, cell, pad, cards: maxCards, apprentices, treeAt } = layout(cols, scroll.bodyRows - (meetingView ? MEETING_ROWS : 0), placement, members.length, showsCard(team), codexCard ? 3 : 0, view === 'compact')
    // Only a finished batch bows all the villagers at once, so that marks the harvest bow, not a lone shutdown bow after it.
    const together = members.every(m => bowing[m.agent.id])
    const harvestBow = together && isAllDone(team)
    // The harvest tree grows with the all-villagers bow, a step for each tick that is left, and is whole once the bow is over, on a lone bow and in static mode.
    const left = Math.max(0, ...Object.values(bowing))
    const grown = harvestBow && !still && left ? Math.max(1, TREE_STEPS - left) : TREE_STEPS
    // The seats run row by row, and the tree's seat, if it has one, holds no member.
    const seats: (ReturnType<typeof villagers>[number] | undefined)[] = [...members]
    if (treeAt !== undefined) seats.splice(treeAt, 0, undefined)
    const leadSeat = seats.findIndex(m => m?.agent.kind === 'lead')
    const lines = Array.from({ length: Math.ceil(seats.length / perRow) }, (_, i) => seats.slice(i * perRow, (i + 1) * perRow))
    // Subagents by parent seat, then spawn order. An apprentice row that overflows gives its last cell to the count of those left out.
    // shortcut: guests have no inline or narrow-dock representation; add one alongside the sub count if needed.
    const guests = await getGuests($)
    const figures = apprentices && !simple ? members.flatMap(({ agent, subs }) => [
      ...subs.map(sub => ({ agent, sub, guest: undefined as Guest | undefined })),
      ...guests.filter(guest => guest.parentId === agent.id).map(guest => ({ agent, sub: undefined, guest })),
    ]) : []
    const perLine = Math.floor(cols / APPRENTICE_CELL)
    const shown = figures.length > perLine * APPRENTICE_LINES ? figures.slice(0, perLine * APPRENTICE_LINES - 1) : figures
    const cells = shown.map(({ agent, sub, guest }) => {
      if (guest) {
        const usage = ` · 5h ${guest.percent === undefined ? '?' : `${guest.percent}%`}`

        return (
          <Box key={`apprentice-${guest.id}`} width={APPRENTICE_CELL}>
            <Text wrap="truncate-end">
              <Text color={guestColor}>{CODEX_LOOK.rows[0]}</Text>
              {' '}<Text bold color={guestColor}>{fit(guest.label, APPRENTICE_CELL - 5 - columnsOf(usage))}{usage}</Text>
              {'\n'}<Text color={guestColor}>{CODEX_LOOK.rows[1]}</Text>
              {' '}{fit(`${agent.name} · ${GUEST_ACTIVITY[guest.activity] ?? guest.activity}`, APPRENTICE_CELL - 5)}
            </Text>
          </Box>
        )
      }
      if (!sub) return <Box width={APPRENTICE_CELL} />
      const color = creatures[agent.colour ?? 0]
      // A bow drops the figure one row, and the empty row above it keeps the caption where it was.
      const bows = !still && isBowing(bowing[sub.id])
      const [top, bottom] = bows ? ['   ', APPRENTICES[0]] : APPRENTICES
      const room = APPRENTICE_CELL - 5

      return (
        <Box key={`apprentice-${sub.id}`} width={APPRENTICE_CELL}>
          <Button key={sub.id} plain onPress={() => void watch($, sub.id)}>
            <Text wrap="truncate-end">
              <Text color={color}>{top}</Text>
              {' '}
              <Text bold color={color}>
                {fit(sub.purpose ?? sub.name, room)}
              </Text>
              {'\n'}
              <Text color={color}>{bottom}</Text>
              {' '}
              {sub.quiet === undefined || ENDED.has(sub.status) ? (
                fit(`${agent.name} · ${statusWord(sub)}`, room)
              ) : (
                <Text>
                  {fit(agent.name, room - 3 - quietWord(sub.quiet!).length)}
                  {' · '}
                  <Text color="warning">{quietWord(sub.quiet!)}</Text>
                </Text>
              )}
            </Text>
          </Button>
        </Box>
      )
    })
    if (shown.length < figures.length) {
      cells.push(
        <Box key="apprenticemore" width={APPRENTICE_CELL}>
          <Text dimColor>{`+${figures.length - shown.length} more`}</Text>
        </Box>,
      )
    }

    return (
      <Box flexDirection="column">
        {showsCard(team) ? (
          <Box flexDirection="column">
            {simple && needsLines(ui, team)}
            {harvest($, ui, team, cols, creatures, codexCard)}
          </Box>
        ) : empty ? (
          <Box flexDirection="column">
            <Text dimColor>{NO_TASKS}</Text>
            {setUp(!!(await teamsOn), !!(await hasTaskTools), !!team.leadRules).map(line => (
              <Text key={line} dimColor={line.startsWith('✓')}>{line}</Text>
            ))}
          </Box>
        ) : simple ? (
          <Box flexDirection="column">{needsLines(ui, team)}</Box>
        ) : (
          <Box>
            {keys.map(k => column(ui, k, TITLES[k], board[k], widths[k], maxCards, creatures, titleColour(k, checking)))}
          </Box>
        )}
        <Box key="rule">
          <Text dimColor wrap="truncate-end">{fit(rule, cols - BOARD_BUTTON - 1).padEnd(cols - BOARD_BUTTON - 1, '─') + ' '}</Text>
          <Button key="board" plain onPress={() => void openBoard($)}>
            <Text bold>board</Text>
          </Button>
          <Text dimColor>{' ─'}</Text>
        </Box>
        {simple && roster($, ui, team, members, cols, creatures, { tokens: await tokensByAgent($), quiet: await getQuiet($) })}
        {(simple ? [] : lines).map((line, i) => (
          <Box key={`row-${i}`} marginTop={i ? 1 : 0}>
            {line.map(member => {
              // The tree sits where a creature would, with its pot on the art's last row.
              if (!member) {
                return (
                  <Box key="cell-tree" width={cell}>
                    <Box flexDirection="column" paddingLeft={Math.floor((cell - TREE_WIDTH) / 2)} paddingTop={1}>
                      {drawTree(ui, runTree(team, grown))}
                    </Box>
                  </Box>
                )
              }
              const { agent, subs } = member
              const color = creatures[agent.colour ?? 0]
              const asking = awaitsYou(team, agent)
              const running = !still && agent.status === 'running' && !asking
              const failed = agent.status === 'failed'
              // A bow drops the creature one art line, which is two rows at 2x, so those rows go.
              // In an all-villagers bow each seat goes down a frame after the one to its left.
              const seat = members.findIndex(m => m.agent.id === agent.id)
              const spot = seats.indexOf(member)
              const bows = !still && isBowing(bowing[agent.id], together ? members.length - 1 - seat : 0)
              const at = frame + phaseOf(agent.id)
              const slide = still ? 0 : (ARRIVAL_OFFSETS[arriving[agent.id] ?? 0] ?? 0)
              const design = agent.creature ?? 0
              const talk = converse(team, agent, seats.map(m => m?.agent.id ?? ''), perRow)
              const felt = mood(team, agent, running, at, bows, handedIn(team, agent) ? lookToward(spot, leadSeat, perRow) : (talk?.look ?? (treeAt === undefined ? undefined : lookToward(spot, treeAt, perRow))))
              // A fresh lead bows with lids and sparkles over its seat alone, where a finished teammate bows with happy eyes.
              // A bow of the lead's own, such as the harvest bow, wins over it.
              const welcomed = !still && welcome > 0 && agent.kind === 'lead' && !bows && !asking
              const eyes = welcomed && felt !== 'failed' ? 'lids' : felt
              const art = face(scale === 2 ? grow(ART[design]!) : ART[design]!, design, scale, eyes)
              const drawn = bows || welcomed ? [...Array.from({ length: scale }, () => []), ...art.slice(0, -scale)] : art
              // The squares sit right of the head's centre and replace the notes, but a question or the harvest bow's sparkle still shows.
              const speech = talk?.speech && !asking && !(bows && harvestBow) && !welcomed ? talk.speech : undefined
              const notes = asking ? '!' : (bows && harvestBow) || welcomed ? SPARKLE[at % SPARKLE.length] : running ? NOTES[at % NOTES.length] : ' '
              const row = rosterRow(team, agent, { creatures })
              const spinner = running ? SPINNER[at % SPINNER.length]! : ''
              const words = row.word
              // A bow already shows these eyes, and the art is a row lower then.
              const greets = !failed && !asking && !bows && !welcomed
              const [eyeA, eyeB] = EYES[design]!
              const happy = happyEyes(scale, eyes)
              const hello = (left: number, top: number, text: string) => (
                <Box position="absolute" left={left} top={top} display="none" hover={{ display: 'flex' }}>
                  <Text color={color}>{text}</Text>
                </Box>
              )
              const meeting = meetingOf(team, agent.id)
              const name = agent.kind === 'lead' ? `• ${agent.name}` : agent.name

              return (
                <Box key={`cell-${agent.id}`} width={cell}>
                  <Box flexDirection="column" width={cell} paddingLeft={pad + slide}>
                    {speech ? (
                      <Text color={speech === 'speaker' ? 'text' : undefined} dimColor={speech === 'listener'}>
                        {' '.repeat(6 * scale) + SPEECH[speech][scale === 2 ? 'two' : 'one']}
                      </Text>
                    ) : (
                      <Text color={asking ? 'warning' : color}>{(scale === 2 ? '     ' : '') + notes}</Text>
                    )}
                    <Text color={failed ? 'inactive' : color} wrap="truncate-end">
                      {drawn.map((row, i) => [...row.map(seg => (seg.color ? <Text color={seg.color}>{seg.text}</Text> : seg.text)), i < drawn.length - 1 ? '\n' : ''])}
                    </Text>
                    <Button key={agent.id} plain onPress={() => void (meeting ? openMeeting($, meeting) : watch($, agent.id))}>
                      <Text bold color={failed ? 'inactive' : color} wrap="truncate-end">
                        {fit(name, cell - pad - 2)}
                      </Text>
                    </Button>
                    <Text color={row.color} wrap="truncate-end">
                      {spinner && <Text color={color}>{spinner}</Text>}
                      {(spinner && ' ') + fitWords(words, cell - pad - 2 - (spinner ? columnsOf(spinner) + 1 : 0))}
                    </Text>
                    {!apprentices && subs.length > 0 && (
                      <Text dimColor wrap="truncate-end">
                        {fit(`${'∙'.repeat(Math.min(subs.length, 3))} ${subs.length} sub`, cell - pad - 2)}
                      </Text>
                    )}
                  </Box>
                  {greets && hello(pad + slide + (scale === 2 ? 8 : 3), 0, HELLO)}
                  {greets && hello(pad + slide + eyeA * scale + happy.dx, scale === 2 ? 3 : 2, happy.text)}
                  {greets && hello(pad + slide + eyeB * scale + happy.dx, scale === 2 ? 3 : 2, happy.text)}
                </Box>
              )
            })}
          </Box>
        ))}
        {cells.length > 0 && (
          <Box key="apprentices" flexDirection="column">
            <Text dimColor>{`─ apprentices ${'─'.repeat(Math.max(0, cols - 14))}`}</Text>
            {Array.from({ length: Math.ceil(cells.length / perLine) }, (_, i) => (
              <Box key={`apprenticerow-${i}`}>{cells.slice(i * perLine, (i + 1) * perLine)}</Box>
            ))}
          </Box>
        )}
        {meetingView && (
          <Box key="meeting" flexDirection="column">
            <Text dimColor>{`─ meeting ${'─'.repeat(Math.max(0, cols - 10))}`}</Text>
            {meetingView}
          </Box>
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: BOARD }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const team = await getModel($)
    const { creatures, checking } = await getPalette($)
    const cards = columns(team)
    // DONE is newest first, and ids are in creation order.
    cards.done.reverse()
    const { done, total } = progress(team)
    const parts = [`${done} of ${total} done`, ...(['doing', 'checking', 'needs'] as const).filter(k => cards[k].length).map(k => `${cards[k].length} ${k === 'needs' ? 'needs you' : k}`)]
    if (!total && !team.needsYou.length) return <Text dimColor>no tasks yet</Text>

    return (
      <Box flexDirection="column">
        <Text>{parts.join(' · ')}</Text>
        {BOARD_GROUPS.filter(k => cards[k].length).map(k => (
          <Box key={`group-${k}`} flexDirection="column" marginTop={1}>
            <Text bold color={titleColour(k, checking)}>{`${TITLES[k]} ${cards[k].length}`}</Text>
            {cards[k].map((card, i) => (
              <Box key={`card-${k}-${i}`} flexDirection="column">
                <Text>
                  {card.moved ? '▸' : '·'} {card.text}
                  {card.owner && <Text color={card.gone ? 'inactive' : creatures[card.owner.colour ?? 0]}> {card.owner.name}</Text>}
                  {card.strikes ? <Text color="warning">{` try ${card.strikes + 1}`}</Text> : null}
                  {(card.gone || card.reopened) && <Text color={card.gone ? 'error' : undefined}>{(card.gone ? ' gone' : '') + (card.reopened ? ` ↺${card.reopened}` : '')}</Text>}
                </Text>
                {k === 'done' && card.evidence && <Text dimColor>{`  ${card.evidence}`}</Text>}
              </Box>
            ))}
          </Box>
        ))}
      </Box>
    )
  })
}
