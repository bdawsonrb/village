import { atom, read, update } from 'claude-code'
import type { On, SessionMessage } from 'claude-code'

import { AGENT_VIEW } from './commands'
import { ART, fit } from './creatures'
import { LEAD, oneLine, statusWord } from './model'
import { attemptTokens } from './runlog'
import { getModel } from './team'
import { getPalette } from './theme'

const LAST = 50

// Declared here because the module's state scan only follows atoms defined in the same file.
const watching = atom({ plugin: 'village', key: 'watching' } as const, null as string | null)
// Bumped when the watched agent's turn ends, so the render reads it and redraws.
const agentViewTick = atom({ plugin: 'village', key: 'agentViewTick' } as const, 0)

// 1234567 reads `1.2M`, so a header stays short however many tokens an agent has used.
const compact = (n: number) => (n >= 999_500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n))

const MESSAGE = /<teammate-message([^>]*)>([\s\S]*?)<\/teammate-message>/g
const attr = (attrs: string, name: string) => attrs.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1]

// A message from another agent arrives wrapped in markup, so we show it as `sender: summary`, or its first line.
const plain = (text: string) =>
  text.replace(MESSAGE, (_, attrs: string, body: string) => {
    const from = attr(attrs, 'teammate_id') ?? 'agent'

    return `${from === 'team-lead' ? 'lead' : from}: ${attr(attrs, 'summary') || body.trim().split('\n')[0]}`
  })

// One line per prompt, reply or tool call, newest last.
export function entries(messages: readonly SessionMessage[]): string[] {
  // For a teammate the engine puts the messages it holds ahead of the saved transcript, so a prompt in that leading run that comes again later is a copy.
  const run = messages.findIndex(m => m.role !== 'user')
  const end = run < 0 ? messages.length : run
  const kept = messages.filter((m, i) => i >= end || !messages.slice(i + 1).some(n => n.role === 'user' && n.text === m.text))

  return kept
    .flatMap(m => [
      ...(m.text.trim() ? [`${m.role === 'user' ? '›' : '•'} ${oneLine(plain(m.text))}`] : []),
      ...m.toolUses.map(u => `· ${u.tool}`),
    ])
    .slice(-LAST)
}

export function registerAgentView(on: On) {
  // Every reason ends a turn that may have added messages. A matcher is needed because team.ts already hooks turn.complete unmatched.
  on('turn.complete', { reason: ['answer', 'aborted', 'refusal', 'error'] }, async ($, e, next) => {
    const id = await read($, watching)
    if (id && (id === LEAD ? e.agentId === undefined : e.agentId === id)) await update($, agentViewTick, n => n + 1)

    return next(e)
  })

  // shortcut: redraws on turn end, so a long turn's tool calls only show once it finishes or the model changes.
  on('ui.render', { component: 'Pane', requestId: AGENT_VIEW }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const id = await read($, watching)
    await read($, agentViewTick)
    const agent = id ? (await getModel($)).agents[id] : undefined
    const { creatures } = await getPalette($)
    if (!id || !agent) return <Text dimColor>Pick a creature in the village to watch it.</Text>

    const { bodyColumns: cols, view } = e.props as { bodyColumns: number; view: { agentId?: string } }
    const tokens = id === LEAD ? undefined : await attemptTokens($, id)
    const found = await $.session.messages({ agentId: id === LEAD ? undefined : id })
    const lines = 'deny' in found ? [] : entries(found)
    const swap =
      id !== LEAD && view.agentId !== id
        ? { label: `talk to ${agent.name}`, view: { agentId: id } }
        : view.agentId !== undefined ? { label: 'back to lead', view: {} } : undefined

    return (
      <Box flexDirection="column">
        <Box>
          <Text color={creatures[agent.colour ?? 0]}>{`${ART[agent.creature ?? 0]![1].trim()} `}</Text>
          <Text bold>{agent.name}</Text>
          {agent.purpose && <Text dimColor> {agent.purpose}</Text>}
          <Text color={agent.status === 'failed' ? 'error' : undefined}> {statusWord(agent)}</Text>
          {agent.model && <Text dimColor> {agent.model}</Text>}
          <Text> </Text>
          {swap && (
            <Button key="swap" onPress={() => void $.ui.view(swap.view).then(r => r.deny && $.ui.toast(r.deny))}>
              {swap.label}
            </Button>
          )}
        </Box>
        {tokens ? <Text dimColor wrap="truncate-end">tokens {compact(tokens)} through last turn</Text> : null}
        {lines.length === 0 && <Text dimColor>No entries yet.</Text>}
        {lines.map(line => (
          <Text wrap="truncate-end">{fit(line, cols)}</Text>
        ))}
      </Box>
    )
  })
}
