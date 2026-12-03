import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { Channel, ChannelTexts, ClosedMeeting, Face, Reaction, Tally, Team } from '../types'
import { MEETING, faceOf, tallied, tallyOf } from './channel'
import { ART, fit, width } from './creatures'
import { getModel } from './team'
import { getPalette } from './theme'

// Declared here because the module's state scan only follows atoms defined in the same file.
const viewing = atom({ plugin: 'village', key: 'viewing' } as const, null as string | null)
const channelPosts = atom({ plugin: 'village', key: 'channelPosts' } as const, {} as Record<string, ChannelTexts>)
const closedMeetings = atom({ plugin: 'village', key: 'closedMeetings' } as const, [] as ClosedMeeting[])
const recap = atom({ plugin: 'village', key: 'recap' } as const, null as string | null)

// How many meetings the flip row lists.
const CHIPS = 6

export type Shown = ClosedMeeting & { open: boolean; waiting: string[]; silent: string[] }

// Who posted in the round, the only round of a one-round meeting.
const said = (posts: ClosedMeeting['posts'], round = 1) => new Set(posts.filter(post => (post.round ?? 1) === round).map(post => post.from))

export function shownOpen(team: Team, channel: Channel, texts: ChannelTexts): Shown {
  const posts = texts.posts.map((post, i) => {
    const tally = tallyOf(texts, i + 1)

    return { from: faceOf(team, post.from).name, text: post.text, ...(post.round && { round: post.round }), ...(Object.keys(tally).length && { tally }), ...(post.late && { late: post.late }) }
  })
  const heard = said(posts, channel.round)
  const name = (id: string) => faceOf(team, id).name
  const seats = channel.seats ?? []

  return {
    topic: channel.topic,
    question: texts.question,
    chair: name(channel.chair),
    members: texts.invited.map(id => faceOf(team, id)),
    posts,
    ...(channel.rounds && { round: channel.round, rounds: channel.rounds }),
    open: true,
    waiting: [...channel.members.filter(id => !channel.posted.includes(id)).map(name), ...seats],
    silent: texts.invited.filter(id => !channel.members.includes(id)).map(name).filter(n => !heard.has(n)),
  }
}

export function shownClosed(meeting: ClosedMeeting): Shown {
  const heard = said(meeting.posts, meeting.round)

  return { ...meeting, open: false, waiting: [], silent: meeting.members.map(m => m.name).filter(n => !heard.has(n)) }
}

// The reactions on posts taken together, for the line that stands in for hidden posts.
const sum = (posts: ClosedMeeting['posts']) => {
  const total: Tally = {}
  for (const { tally } of posts) for (const [r, n] of Object.entries(tally ?? {}) as [Reaction, number][]) total[r] = (total[r] ?? 0) + n

  return total
}

const TONE = { '+1': 'success', '-1': 'error', '?': 'warning' } as const

const list = (names: string[]) => names.join(', ')

// Rows a text takes at the given width, counting each line break and wrap. The width is trimmed a tenth, since words wrap before the edge.
const rowsOf = (text: string, cols: number) => text.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(width(line) / (cols * 0.9))), 0)

const cut = (text: string, rows: number, cols: number) => fit(text.replace(/\s+/g, ' '), Math.max(1, Math.floor(rows * cols * 0.9) - 1))
// The first lines of a text that fit in the rows, with a closing line of … when some are left out.
function head(text: string, rows: number, cols: number) {
  const lines = text.split('\n')
  const kept: string[] = []
  while (kept.length < lines.length && rowsOf([...kept, lines[kept.length]!].join('\n'), cols) <= rows - 1) kept.push(lines[kept.length]!)
  return [...(kept.length ? kept : [cut(lines[0]!, rows - 1, cols)]), '…'].join('\n')
}

type Labelled = ClosedMeeting['posts'][number] & { label?: string }

// The newest posts that fit in the rows left, with the newest cut short when even it does not fit. The rest are counted as hidden.
function fitPosts(posts: Labelled[], cols: number, rows: number) {
  if (rows < 1) return { kept: [], hidden: 0 }
  const frame = (post: Labelled) => (post.label ? 3 : 2)
  const need = (post: Labelled) => frame(post) + rowsOf(post.text, cols)
  if (posts.reduce((n, post) => n + need(post), 0) <= rows) return { kept: posts, hidden: 0 }

  // Some posts are hidden, so a row is kept for the line that says how many.
  const kept: Labelled[] = []
  let left = rows - 1
  for (const post of posts.toReversed()) {
    if (need(post) > left) break
    kept.unshift(post)
    left -= need(post)
  }
  const last = posts[posts.length - 1]!
  if (kept.length === 0 && left > frame(last)) kept.push({ ...last, text: cut(last.text, left - frame(last), cols) })
  return { kept, hidden: posts.length - kept.length }
}

type Ui = ReturnType<EngineInterface['ui']['resolve']>

// The meeting's tree, or undefined when there is no meeting to show. onlyOpen leaves out closed meetings.
export async function meetingBody($: EngineInterface, ui: Ui, cols: number, onlyOpen: boolean, rows?: number) {
  const { Box, Text, Button } = ui
  const team = await getModel($)
  const { creatures } = await getPalette($)
  const texts = await read($, channelPosts)
  const closed = await read($, closedMeetings)
  const wanted = await read($, viewing)
  const recapped = await read($, recap)
  // A closed meeting is hidden while a meeting of the same topic is open, so a topic names one meeting.
  const history = closed.filter(c => !team.channels?.[c.topic]).map(shownClosed)
  const open = Object.values(team.channels ?? {}).flatMap(c => (texts[c.topic] ? [shownOpen(team, c, texts[c.topic]!)] : []))
  // The village shows open meetings, or else recaps the last closed one.
  const all = onlyOpen ? (open.length ? open : history.filter(m => m.topic === recapped)) : [...history, ...open]
  if (all.length === 0) return undefined

  const shown = all.findLast(m => m.topic === wanted) ?? all[all.length - 1]!
  const face = (who: Face | undefined) => (who ? `${ART[who.creature]![1].trim()} ` : '')
  const color = (name: string) => creatures[shown.members.find(m => m.name === name)?.colour ?? 0]
  const state = shown.open ? 'open' : shown.decision !== undefined ? 'decided' : 'closed, no decision'

  // With a row limit the posts give way, oldest first, so the rows below them, the decision above all, stay on screen.
  const base =
    (all.length > 1 ? 1 : 0) + 2 +
    (shown.waiting.length > 0 || shown.silent.length > 0 ? 1 : 0) + (shown.waiting.length > 0 ? 1 : 0) + (shown.silent.length > 0 ? 1 : 0)
  // A decision taller than the rows is cut short, leaving one row for the question, and the question is cut to what is left.
  const limit = rows ?? Infinity
  const decided = shown.decision === undefined ? undefined : rowsOf(shown.decision, cols) > limit - base - 3 ? head(shown.decision, Math.max(2, limit - base - 3), cols) : shown.decision
  const other = base + (decided === undefined ? 0 : 2 + rowsOf(decided, cols))
  const room = Math.max(1, limit - other)
  const asked = `Q  ${shown.question}`
  const question = rowsOf(asked, cols) > room ? cut(asked, room, cols) : asked
  // With two rounds, the first post of each round carries the round's name above it. A late post sits among a later round's posts, so it gets no label of its own.
  const posts: Labelled[] = shown.posts.map((post, i) => (shown.rounds && !shown.posts.slice(0, i).some(p => p.round === post.round) ? { ...post, label: `round ${post.round}` } : post))
  const { kept, hidden } = rows === undefined ? { kept: posts, hidden: 0 } : fitPosts(posts, cols, rows - other - rowsOf(question, cols))
  const first = shown.posts.length - kept.length

  return (
    <Box flexDirection="column">
      {all.length > 1 && (
        <Box>
          {all.slice(-CHIPS).map((m, i) => (
            <Box key={`chip-${i}`}>
              <Button key={`chip-${i}`} onPress={() => void update($, viewing, () => m.topic)}>
                {`${m === shown ? '▸ ' : ''}${fit(m.topic, 14)}`}
              </Button>
              <Text> </Text>
            </Box>
          ))}
        </Box>
      )}
      <Text wrap="truncate-end">
        <Text bold>{fit(shown.topic, cols - 30 - (shown.rounds ? 15 : 0))}</Text>
        <Text dimColor>{` ${shown.members.length} attending · chaired by ${shown.chair} · ${shown.rounds ? `round ${shown.round} of ${shown.rounds} · ` : ''}`}</Text>
        <Text color={shown.open ? 'warning' : shown.decision !== undefined ? 'success' : 'inactive'}>{state}</Text>
      </Text>
      <Text dimColor>{'─'.repeat(cols)}</Text>
      <Text>{question}</Text>
      {hidden > 0 && (
        <Text wrap="truncate-end">
          <Text dimColor>{`${hidden} earlier ${hidden === 1 ? 'post' : 'posts'} hidden`}</Text>
          {tallied(sum(shown.posts.slice(0, first))).map(t => (
            <Text key={t.reaction} color={TONE[t.reaction]}>{`  ${t.text}`}</Text>
          ))}
        </Text>
      )}
      {kept.map((post, k) => {
        const i = first + k
        return (
          <Box key={`post-${i}`} flexDirection="column" marginTop={1}>
            {post.label && <Text dimColor>{post.label}</Text>}
            <Text>
              <Text color={color(post.from)}>{face(shown.members.find(m => m.name === post.from))}</Text>
              <Text bold color={color(post.from)}>{post.from}</Text>
              <Text dimColor>{` #${i + 1}`}</Text>
              {post.late && <Text dimColor>{'  late'}</Text>}
              {tallied(post.tally).map(t => (
                <Text key={t.reaction} color={TONE[t.reaction]}>{`  ${t.text}`}</Text>
              ))}
            </Text>
            <Text>{post.text}</Text>
          </Box>
        )
      })}
      {(shown.waiting.length > 0 || shown.silent.length > 0) && <Text> </Text>}
      {shown.waiting.length > 0 && <Text dimColor>{`waiting on ${list(shown.waiting)}`}</Text>}
      {shown.silent.length > 0 && <Text color="inactive">{`no answer from ${list(shown.silent)}`}</Text>}
      {shown.decision !== undefined && (
        <Box flexDirection="column" marginTop={1}>
          <Text bold color="success">decision</Text>
          <Text>{decided}</Text>
        </Box>
      )}
    </Box>
  )
}

export function registerMeeting(on: On) {
  on('ui.render', { component: 'Pane', requestId: MEETING }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Text } = ui
    const { bodyColumns: cols } = e.props as { bodyColumns: number }

    return (await meetingBody($, ui, cols, false)) ?? <Text dimColor>No meeting yet. One opens here when a meeting is called.</Text>
  })
}
