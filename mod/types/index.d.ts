/** A wrapper call visiting the apprentices; kept separate from Claude's roster. */
export type CodexGuest = {
  id: string
  parentId: string
  label: string
  cwd?: string
  startedAt: number
  activity: string
  percent?: number
  endedAt?: number
  log?: string
}

/** Codex's calls this session and the plan's use as the last usage line gave it, kept after the apprentice guests leave so the harvest card can show them. */
export type CodexUse = { calls: { at: number; label: string }[]; five?: number; week?: number; readAt?: number }

export type AgentStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'idle'
  | 'completed'
  | 'failed'
  | 'killed'

export type Agent = {
  id: string
  kind: 'lead' | 'teammate' | 'subagent'
  name: string
  parentId?: string
  status: AgentStatus
  activity: string
  /** Design and colour indices, for the lead and teammates only. */
  creature?: number
  purpose?: string
  colour?: number
  /** The model that answered its latest turn. */
  model?: string
  /** The header of the lead's open question to the person. */
  question?: string
  /** The subject of its task the lead last verified, shown until it starts another. */
  checked?: string
  /** When a subagent finished, so its glyph can go 10 seconds later. */
  endedAt?: number
  /** A teammate that approved a shutdown, held stopped until its next turn starts. */
  shutdown?: true
  /** A teammate that ended and lingered, so the villagers row skips it. */
  left?: true
  /** When a subagent's last move was, set by the watchdog once it has been still for its window and cleared by its next move. */
  quiet?: number
  /** A member of an open channel, so its status reads `meeting`. */
  meeting?: true
}

export type TaskState = 'todo' | 'doing' | 'done'

export type Task = {
  id: string
  subject: string
  owner?: string
  state: TaskState
  /** Set on a done task the lead checked, with its one line of evidence. A task taken as checked has none. */
  verified?: { evidence?: string }
  /** The pull request number the lead gave with `TaskUpdate` `metadata.pr`. Nothing looks it up. */
  pr?: number
  /** How many times the task went from done back to not done. */
  reopened?: number
  /** How many strikes the lead recorded on the task, each with `TaskUpdate` `metadata.strike`. */
  strikes?: number
  /** The reason the lead gave with its latest strike. */
  struck?: string
  /** The lead was told this done, unverified card is hidden from `TaskList`, and is not told again. */
  reminded?: boolean
  /** When the task first moved to in progress, in epoch milliseconds. */
  startedAt?: number
  /** When the task last moved to done, in epoch milliseconds. A reopened task loses it. */
  doneAt?: number
}

export type NeedsYou = {
  id: string
  kind: 'question' | 'permission' | 'idle'
  agentId: string
  text: string
}

export type Message = { from: string; to: string; text: string }

/** An open channel: a question its chair put to its members, answered by posts, until the chair decides. */
export type Channel = {
  topic: string
  /** The chair's agent id, `lead` for the lead. */
  chair: string
  /** Who opened the channel, kept only when it named another chair, so it hears if that chair leaves. */
  opener?: string
  /** The agent ids of the members still in, in the order the chair named them. */
  members: string[]
  /** The members that have posted in this round. */
  posted: string[]
  /** The members whose turn began with the opening message and is still running. */
  hearing: string[]
  /** The members whose turn began with the opening message and has completed. */
  heard: string[]
  /** The members the round's message was delivered to, whose next post answers this round even if it was delivered into a running turn. */
  delivered?: string[]
  /** The latest post's sender and time. */
  last?: { from: string; at: number }
  /** The round under way and how many there are, both absent for a one-round channel. */
  round?: number
  rounds?: 2
  /** The names of seats still open, each taken by the teammate of that name with its first post. Absent once all are taken or freed. */
  seats?: string[]
  /** The round's posts are still to be sent to its members. */
  relay?: true
  /** Teammates that had already left under a seat's name when the channel opened, so their leaving never frees it. */
  stale?: string[]
  /** Teammates already live under a seat's name when the channel opened, whose other work never counts as hearing it, so only their leaving frees the seat. */
  present?: string[]
}

/** `round` is absent in a one-round channel. `late` marks a post kept with a round that had already closed, which the other members were never sent. */
export type Post = { from: string; text: string; at: number; round?: number; late?: true }

export type Reaction = '+1' | '-1' | '?'

/** Reaction counts on one post. */
export type Tally = Partial<Record<Reaction, number>>

/** A channel's texts, kept apart from the model so its change check doesn't carry them. `invited` holds every member's id, those that left included. `post` in a reaction is the post's number, from 1. */
export type ChannelTexts = { question: string; invited: string[]; posts: Post[]; reactions?: { from: string; post: number; reaction: Reaction }[] }

/** An attendee as the meeting view draws it, copied when the meeting closes so it outlives the roster. */
export type Face = { name: string; creature: number; colour: number }

/** A closed meeting kept for the meeting view. `decision` is absent when it closed undecided, and `posts` name their sender. */
export type ClosedMeeting = {
  topic: string
  question: string
  chair: string
  members: Face[]
  posts: { from: string; text: string; round?: number; tally?: Tally; late?: true }[]
  decision?: string
  /** The round it closed in and how many it had, both absent for a one-round meeting. */
  round?: number
  rounds?: 2
}

export type Team = {
  agents: Record<string, Agent>
  tasks: Record<string, Task>
  needsYou: NeedsYou[]
  lastMessage: Message | null
  /** Teammates given a creature so far, so the next one takes the next pair. */
  teammates: number
  /** Lead rules are on: its rules reach the lead, and a done task waits in CHECKING until verified. */
  leadRules?: true
  /** The current run: from the first task made while none was open, with its tallies (`failed` counts teammates that failed during it) and the ids of the tasks made during it. `end` is the last verification, and `open` the needs-you items still open then. `number` is this run's place in the run summaries in `.village/runs/`, itself included, and is absent when they could not be counted. `path` is the run summary's file, kept so a run reopened after the harvest rewrites it. `asked` lists the questions and permission items raised during the run, since answered ones leave `needsYou`. */
  run?: { start: number; end?: number; needs: number; dropped: number; failed: number; tasks: string[]; open?: number; number?: number; path?: string; cost?: number; costStart?: number | null; asked?: { at: number; name: string; text: string }[] }
  /** The lead's context as a whole percentage, from the last measure. Absent just after a compaction. */
  context?: number
  /** The id of the task whose state the latest successful TaskUpdate changed. Its card leads with ▸. A TaskList seed never sets it. */
  moved?: string
  /** The open channels by topic. A closed channel is removed. */
  channels?: Record<string, Channel>
  /** When each attendee's meeting was decided, by agent id. */
  decided?: Record<string, { topic: string; at: number }>
  /** The team-idle item has been raised by a lead turn that ended with an answer, and the team hasn't been busy since, so raising it again plays no tone. */
  rested?: true
}

/** When the person last sent a prompt, and the tasks done, strikes and questions asked since, for the village rule's digest. */
export type Typed = { at: number; done: number; strikes: number; asked: number }

/** One state of a dev scene: the values it shows while live writes to them are held. A value a step leaves out is not held. */
export type SceneStep = { team: Team; closedMeetings?: ClosedMeeting[]; recap?: string | null; channelPosts?: Record<string, ChannelTexts>; codexGuests?: CodexGuest[]; codexUse?: CodexUse; welcome?: boolean }

/** One check the project runs. `argv` is run without a shell. `fix` is text for the person and the agents, `timeoutMs` a per-gate limit. */
export type Gate = { name: string; argv: string[]; timeoutMs?: number; fix?: string }

export type VillageConfig = {
  meetings: boolean
  /** A 0 turns a lean nudge off. With both at 0, the lean rule is left out of the rules row. */
  lean: { reads: number; reportLines: number }
  contract: boolean
  strikes: boolean
  /** Where the state files live: committed at the repo root, or in a gitignored .village/. */
  state: 'repo' | 'local'
  /** bots names the review bots that comment on PRs. */
  review: { codex: boolean; bots: string[] }
  /** `off` is also what an unknown value means. */
  unattended: 'integration-branch' | 'off'
  /** false switches the safety refusals off. */
  safety: false | { protect: string[] }
  /** Who merges approved PRs. Anything other than `lead` means `user`. */
  merge: 'user' | 'lead'
  /** How agents' models are picked: `standard`, `haiku-first`, `custom`, or one model (`fable`, `opus`, `sonnet`, `haiku` or a `claude-*` id) for every agent. */
  models: string
  /** `ask`: the lead asks before each PR opens. `auto`: PRs open without asking. */
  prs: 'ask' | 'auto'
  /** `dialog`: the mod raises a permission dialog for the lead's PR, merge and GitHub posting commands, and refuses them from teammates. */
  approvals: 'dialog' | 'rules'
  /** The project's checks, from `gates` in the config files. A list in the local file replaces the committed one. */
  gates: Gate[]
  /** false leaves the council piece out of the rules row. The seats map each standing seat to what it argues for. */
  council: false | { seats: Record<string, string> }
  /** The village's view until `/village view` sets one for the session. */
  view: ViewMode
}

export type ViewMode = 'full' | 'compact' | 'simple'

declare module 'claude-code' {
  interface PluginState {
    village: {
      model: Team
      villagePlaced: boolean
      watching: string | null
      agentViewTick: number
      muted: boolean
      sound: boolean
      still: boolean
      /** The view the person chose with `/village view`, or null to follow the config's `view`. */
      view: ViewMode | null
      /** Whole minutes of silence by agent id, for teammates holding a task the watchdog finds quiet. Written on the watchdog's tick. */
      quiet: Record<string, number>
      frame: number
      bows: Record<string, number>
      /** Ticks each new teammate has left to slide into its seat. */
      arrivals: Record<string, number>
      /** Ticks a fresh lead has left to bow in after a hand-over. */
      welcome: number
      theme: string
      /** The watchdog's timer was armed this session, so a later load is a re-arm. */
      watchdogArmed: boolean
      codexGuests: CodexGuest[]
      codexUse: CodexUse
      /** The parent permission mode of the last spawn seen, empty before any. */
      permissionMode: string
      /** The lead's context crossed the warning line while leadRules, so it hands over at its next turn end. */
      handoverDue: boolean
      /** The lead rules the lead last got, and the rows that carried them: the whole row, then a note per change since. */
      rulesSent: { rules: string; rows: string[] } | null
      /** Each teammate name's attempts for the run log, newest last, with the tokens its turns have used and the CHANGES rounds counted so far. */
      attempts: Record<string, { model: string; effort: string; tokens: { in: number; out: number; cr: number; cw: number }; codex?: { in?: number; out?: number; cr?: number; cw?: number }; id?: string; rounds?: number; judges?: string[] }[]>
      /** Ids of the agents spawned as the plugin's reviewer, whose CHANGES verdicts count as review rounds. */
      reviewers: string[]
      /** The exact attempt (teammate name and spawn index) each reviewer's turns credit, by reviewer id, or null once that attempt closed. */
      reviewerPairs: Record<string, { key: string; i: number } | null>
      /** A reviewer's token counts from before it is paired with an attempt, by reviewer id. */
      reviewerPending: Record<string, { in: number; out: number; cr: number; cw: number }>
      /** The free-text class each task was created with, by task id, for the run log reason. */
      classes: Record<string, string>
      /** The lead settings from .claude/village.json, read at session start and when lead rules are switched on. */
      villageConfig: VillageConfig
      /** Each open channel's question and posts, by topic. */
      channelPosts: Record<string, ChannelTexts>
      /** The last few closed meetings, oldest first. */
      closedMeetings: ClosedMeeting[]
      /** The topic the meeting view shows, open or closed. */
      viewing: string | null
      /** The topic of the last meeting closed, which the village recaps until it is hidden. */
      recap: string | null
      /** Whether the village is the pane the surface shows, as opposed to placed behind another tab. */
      villageShown: boolean
      /** The person's last prompt and what has risen since, which the village rule's digest shows. */
      typed: Typed | null
      /** The highest usage level logged per rate-limit window, with the reset time that window had. */
      usageSeen: Record<string, { resetsAt?: string; level: number }>
      /** The dev scene on show and its step, or null when live events drive the village. */
      scene: { name: string; step: number; shown: SceneStep } | null
    }
  }
}
