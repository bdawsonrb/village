import type { ClosedMeeting, SceneStep, Team } from '../types'
import { emptyTeam, patchAgent, setTask, withAgent } from './model'

const START = 1_700_000_000_000

// Scenes are built with the model's own helpers, so they keep the shape real events give the model.
function crew(names: string[], purposes: string[]): Team {
  let team: Team = { ...emptyTeam(), leadRules: true }
  names.forEach((name, i) => {
    team = withAgent(team, `a${i + 1}`, 'teammate', name)
    team = patchAgent(team, `a${i + 1}`, { status: 'idle', activity: 'idle', purpose: purposes[i] })
  })

  return team
}

// Gives some tasks of a finished run a pull request number, keyed by task id.
function withPr(team: Team, prs: Record<string, number>): Team {
  for (const [id, pr] of Object.entries(prs)) team = setTask(team, id, { pr })

  return team
}

// A finished run: every task done and verified, and the harvest's run tallies closed.
function harvest(team: Team, tasks: [string, string, string][]): Team {
  for (const [id, subject, owner] of tasks) team = setTask(team, id, { subject, owner, state: 'done', verified: { evidence: 'checked' } })

  return { ...team, run: { start: START, end: START + 600_000, needs: 0, dropped: 0, failed: 0, tasks: tasks.map(([id]) => id), open: 0, cost: 2.34, costStart: 0.5 } }
}

// The same crew with the run still open, its tasks being done and each teammate busy.
function working(team: Team, doing: string[]): Team {
  const { end: _, ...run } = team.run!
  team = { ...team, run }
  for (const task of Object.values(team.tasks)) team = setTask(team, task.id, { state: 'doing', verified: undefined })
  doing.forEach((activity, i) => {
    team = patchAgent(team, `a${i + 1}`, { status: 'running', activity })
  })

  return team
}

const meeting = (members: string[], question: string, decision: string, posts: string[]): ClosedMeeting => ({
  topic: 'seat',
  question,
  chair: 'lead',
  members: members.map((name, i) => ({ name, creature: i + 1, colour: i + 1 })),
  posts: posts.map((text, i) => ({ from: members[i % members.length]!, text })),
  decision,
})

const PAIR = harvest(crew(['weaver', 'miller'], ['build', 'review']), [['1', 'Draw the tree seat', 'weaver'], ['2', 'Review the tree seat', 'miller']])
const PAIR_MEETING = meeting(['weaver', 'miller'], 'Where does the tree sit with two teammates?', 'The tree takes the seat beside the lead.', ['Beside the lead, so the row stays balanced.', 'Agreed, and it keeps the villagers on one row.'])

const FOUR = withPr(harvest(crew(['weaver', 'miller', 'baker', 'potter'], ['build', 'review', 'tests', 'docs']), [
  ['1', 'Draw the tree seat', 'weaver'],
  ['2', 'Review the tree seat', 'miller'],
  ['3', 'Test the seat at 4 agents', 'baker'],
  ['4', 'Document the seat', 'potter'],
]), { 1: 313, 3: 311 })

const LONG_DECISION = [
  'The village keeps the decision on screen until the meeting is hidden, however long it runs.',
  'A decision taller than the rows left is cut short with a closing ellipsis, and the question is cut to what remains.',
  'Posts give way first, oldest first, so the rows below them stay visible and the decision is never the part that is lost.',
  'We ship it this way and revisit only if a real meeting ends with a decision that reads as cut.',
].join('\n')

const MEMBERS = ['weaver', 'miller', 'baker']
const LONG_QUESTION = 'What should the village do with a decision that is taller than the pane has rows for, and what should give way first?'
const LONG_POSTS = [
  'Keep the decision whole and let the posts give way, since the decision is what the person came for.',
  'Agreed, and drop the oldest posts first so the latest argument is still in view next to the decision.',
  'Then the question has to be cut as well when the pane is very short, or the decision pushes it out anyway.',
  'If the question is cut, say so with an ellipsis, so nobody reads a half question as the whole of it.',
]

function openMeeting(): Team {
  let team = crew(MEMBERS, ['build', 'review', 'tests'])
  team = { ...team, run: { start: START, needs: 0, dropped: 0, failed: 0, tasks: [], open: 0 } }
  MEMBERS.forEach((_, i) => {
    team = patchAgent(team, `a${i + 1}`, { meeting: true })
  })
  const members = MEMBERS.map((_, i) => `a${i + 1}`)

  return { ...team, channels: { seat: { topic: 'seat', chair: 'lead', members, posted: ['a1', 'a2'], hearing: [], heard: members } } }
}

const COUNCIL = ['oud', 'pipa', 'sheng']
const COUNCIL_QUESTION = 'Should the village draw reactions as counts or as names?'
const COUNCIL_POSTS = [
  { text: 'Counts. Names crowd the row and the chair only needs the weight.', round: 1 },
  { text: 'Names. A -1 from the architect means more than a -1 from anyone.', round: 1 },
  { text: 'Counts, with the reactor named in the summary text instead.', round: 1 },
  { text: 'I concede the summary point. Counts in the village, names in the summary.', round: 2 },
]

// The gatekeeper chairs a two-round council with a seat for each advisor. Round 1 has sheng's seat still open, and round 2 has reactions in.
function council(round: 1 | 2): Team {
  let team = crew(['sawyer', ...COUNCIL], ['gatekeeper', 'architect', 'simplifier', 'user advocate'])
  team = { ...team, run: { start: START, needs: 0, dropped: 0, failed: 0, tasks: [], open: 0 } }
  const members = round === 1 ? ['a2', 'a3'] : ['a2', 'a3', 'a4']
  for (const id of members) team = patchAgent(team, id, { meeting: true })
  const channel = { topic: 'reactions', chair: 'a1', members, posted: round === 1 ? members : ['a2'], hearing: [], heard: [], round, rounds: 2 as const }

  return { ...team, channels: { reactions: round === 1 ? { ...channel, seats: ['sheng'], last: { from: 'a3', at: START } } : { ...channel, last: { from: 'a2', at: START } } } }
}

const councilPosts = (round: 1 | 2) => ({
  reactions: {
    question: COUNCIL_QUESTION,
    invited: round === 1 ? ['a2', 'a3'] : ['a2', 'a3', 'a4'],
    posts: COUNCIL_POSTS.slice(0, round === 1 ? 2 : 4).map((post, i) => ({ from: `a${(i % 3) + 2}`, at: START + i, ...post })),
    reactions: round === 1 ? [] : [
      { from: 'a3', post: 1, reaction: '+1' as const },
      { from: 'a4', post: 1, reaction: '+1' as const },
      { from: 'a2', post: 2, reaction: '-1' as const },
      { from: 'a4', post: 2, reaction: '?' as const },
    ],
  },
})

function stalled(): Team {
  let team = crew(['weaver', 'miller'], ['build', 'review'])
  team = { ...team, run: { start: START, needs: 2, dropped: 0, failed: 0, tasks: ['1', '2'], open: 0 } }
  team = patchAgent(team, 'a1', { status: 'idle', activity: 'idle' })
  team = patchAgent(team, 'a2', { status: 'running', activity: 'reviewing' })
  team = setTask(team, '1', { subject: 'Draw the tree seat', owner: 'weaver', state: 'done' })
  team = setTask(team, '2', { subject: 'Review the tree seat', owner: 'miller', state: 'doing' })

  return {
    ...team,
    needsYou: [
      { id: 'q-a2', kind: 'question', agentId: 'a2', text: 'miller asks: which branch does the seat target?' },
      { id: 'p-a2', kind: 'permission', agentId: 'a2', text: 'Bash: git push origin tree-seat' },
    ],
  }
}

// Two subagents under the second teammate, one still and one moving.
function quietApprentices(): Team {
  let team = stalled()
  team = patchAgent(team, 's1', { status: 'running', activity: 'reading', purpose: 'scan the watchdog', parentId: 'a2', quiet: START })
  team = patchAgent(team, 's2', { status: 'running', activity: 'reading', purpose: 'find callers', parentId: 'a2' })

  return team
}

// A busy run for the roster: one teammate on a second try, one asking, one finished, and a subagent under the first.
function busy(): Team {
  let team = crew(['miller', 'weaver', 'baker', 'potter'], ['build', 'review', 'tests', 'docs'])
  team = { ...team, run: { start: START, needs: 1, dropped: 0, failed: 0, tasks: ['1', '2', '3', '4', '5'], open: 0 }, context: 55 }
  team = patchAgent(team, 'lead', { status: 'running', activity: 'thinking', model: 'claude-opus-5-5' })
  team = patchAgent(team, 'a1', { status: 'running', activity: 'editing village.tsx', model: 'claude-sonnet-5-5' })
  team = patchAgent(team, 'a2', { status: 'running', activity: 'running tests', model: 'claude-haiku-5-5' })
  team = patchAgent(team, 'a3', { status: 'waiting', activity: 'waiting', model: 'claude-sonnet-5-5' })
  team = patchAgent(team, 'a4', { status: 'completed', activity: 'done', model: 'claude-haiku-5-5' })
  team = patchAgent(team, 's1', { kind: 'subagent', parentId: 'a1', status: 'running', activity: 'reading', purpose: 'read village.tsx', name: 'scout' })
  team = setTask(team, '1', { subject: 'Draw the roster rows', owner: 'miller', state: 'doing' })
  team = setTask(team, '2', { subject: 'Test the roster at 50 columns', owner: 'weaver', state: 'doing', strikes: 1 })
  team = setTask(team, '3', { subject: 'Choose the schema for the run log', owner: 'baker', state: 'doing' })
  team = setTask(team, '4', { subject: 'Document the views', owner: 'potter', state: 'done', verified: { evidence: 'checked' } })
  team = setTask(team, '5', { subject: 'Add the quiet mark', state: 'todo' })

  return { ...team, needsYou: [{ id: 'q-a3', kind: 'question', agentId: 'a3', text: 'which schema for the run log?' }] }
}

// Seven teammates at work, with a subagent under the first, for the views that shrink a big team.
function crowd(): Team {
  const names = ['miller', 'weaver', 'baker', 'potter', 'tanner', 'carter', 'mason']
  let team = crew(names, names.map(() => 'work'))
  team = { ...team, run: { start: START, needs: 0, dropped: 0, failed: 0, tasks: names.map((_, i) => String(i + 1)), open: 0 }, context: 40 }
  names.forEach((name, i) => {
    team = patchAgent(team, `a${i + 1}`, { status: 'running', activity: 'editing village.tsx', model: 'claude-sonnet-5-5' })
    team = setTask(team, String(i + 1), { subject: `Task for ${name}`, owner: name, state: 'doing' })
  })

  return patchAgent(team, 's1', { kind: 'subagent', parentId: 'a1', status: 'running', activity: 'reading', purpose: 'read village.tsx', name: 'scout' })
}

const TIRED = { ...working(PAIR, ['editing village.tsx', 'reading village.tsx']), context: 70 }
// Just after a compaction the measure is absent, so the context is undefined.
const FRESH = { ...TIRED, context: undefined }

export const SCENES: Record<string, SceneStep[]> = {
  roster: [{ team: busy() }],
  crowd: [{ team: crowd() }],
  'tree-pair': [
    { team: working(PAIR, ['editing village.tsx', 'reading village.tsx']), closedMeetings: [PAIR_MEETING], recap: 'seat' },
    { team: PAIR, closedMeetings: [PAIR_MEETING], recap: 'seat' },
  ],
  'tree-four': [
    { team: working(FOUR, ['editing village.tsx', 'reading village.tsx', 'running tests', 'editing README.md']) },
    { team: FOUR },
  ],
  'meeting-long': [
    {
      team: openMeeting(),
      channelPosts: {
        seat: {
          question: LONG_QUESTION,
          invited: MEMBERS.map((_, i) => `a${i + 1}`),
          posts: LONG_POSTS.slice(0, 2).map((text, i) => ({ from: `a${i + 1}`, text, at: START + i })),
        },
      },
    },
    {
      team: harvest(crew(MEMBERS, ['build', 'review', 'tests']), [['1', 'Decide the long decision', 'weaver']]),
      closedMeetings: [meeting(MEMBERS, LONG_QUESTION, LONG_DECISION, LONG_POSTS)],
      recap: 'seat',
      channelPosts: {},
    },
  ],
  'meeting-rounds': [
    { team: council(1), channelPosts: councilPosts(1) },
    { team: council(2), channelPosts: councilPosts(2) },
  ],
  handover: [{ team: TIRED }, { team: FRESH, welcome: true }],
  'codex-harvest': [
    { team: PAIR, codexUse: { calls: [{ at: START + 60_000, label: 'review' }, { at: START + 300_000, label: 'task' }, { at: START + 420_000, label: 'review' }], five: 42, week: 17, readAt: START + 480_000 } },
  ],
  'apprentice-quiet': [{ team: quietApprentices() }],
  'apprentice-stall': [
    {
      team: stalled(),
      codexGuests: [{ id: 'g1', parentId: 'a2', label: 'review', startedAt: START, activity: 'reviewing the diff', percent: 15 }],
    },
  ],
}
