import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import { alwaysOnTokens, auditDocs, estimateTokens, type DocFs } from './auditdocs'
import { showMeeting } from './channel'
import { sceneCommand } from './scene'
import { handover } from './handover'
import { getConfig } from './config'
import { toggleLead, protocolText, rulesFor } from './leadrules'
import { ownerOf } from './model'
import { statsTable } from './runlog'
import { statePaths, stateRoot } from './paths'
import { setup } from './setup'
import { getModel } from './team'
import { setView } from './view'

export const VILLAGE = 'village'
export const AGENT_VIEW = 'agent-view'
export const BOARD = 'board'

const villagePlaced = atom({ plugin: 'village', key: 'villagePlaced' } as const, false)
// Placed but behind another tab is not shown, so a meeting then opens its own pane.
const villageShown = atom({ plugin: 'village', key: 'villageShown' } as const, false)
const recap = atom({ plugin: 'village', key: 'recap' } as const, null as string | null)
const watching = atom({ plugin: 'village', key: 'watching' } as const, null as string | null)

const still = atom({ plugin: 'village', key: 'still' } as const, false)
const muted = atom({ plugin: 'village', key: 'muted' } as const, false)
const sound = atom({ plugin: 'village', key: 'sound' } as const, false)

// A hidden village drops the recap, so the next showing starts without it.
export async function setPlaced($: EngineInterface, value: boolean) {
  if (!value) await update($, recap, () => null)
  await update($, villageShown, () => value)

  return update($, villagePlaced, () => value)
}

// Placement has no event, so the roster tick reads the engine's record and writes the flags only when they differ.
export async function syncPlaced($: EngineInterface) {
  const pane = (await $.ui.panes()).find(p => p.id === VILLAGE)
  const placed = !!pane?.isPlaced
  const shown = !!pane?.isShown
  if (placed === (await read($, villagePlaced)) && shown === (await read($, villageShown))) return false
  await setPlaced($, placed)
  await update($, villageShown, () => shown)

  return true
}

export async function openVillage($: EngineInterface) {
  const opened = await $.ui.open({ id: VILLAGE, title: 'Village' })
  await setPlaced($, opened.isPlaced)

  return opened
}

export async function watch($: EngineInterface, agentId: string) {
  await update($, watching, () => agentId)
  // Opening an open pane only retitles it, so we close it first to bring it forward from behind the village.
  await $.ui.close({ id: AGENT_VIEW })
  await $.ui.open({ id: AGENT_VIEW, title: 'Agent view' })
}

export async function openBoard($: EngineInterface) {
  // Opening an open pane only retitles it, so we close it first to bring it to the front.
  await $.ui.close({ id: BOARD })
  await $.ui.open({ id: BOARD, title: 'Board' })
}

const docFs = ($: EngineInterface): DocFs => ({
  read: path => $.fs.read(path),
  exists: path => $.fs.exists(path),
  list: path => $.fs.list(path),
})

// The tokens every session carries: the root CLAUDE.md with its imports, plus the lead rules while lead rules are on.
async function contextLine($: EngineInterface) {
  const root = await stateRoot($)
  const config = await getConfig($)
  const rules = estimateTokens(rulesFor(config, root, await protocolText($, config).catch(() => '')))
  const docs = await alwaysOnTokens(docFs($), root)

  return `always-on context: ~${docs + rules} tokens (instruction files ~${docs}, lead rules ~${rules} while leadRules)`
}

export function registerCommands($: EngineInterface) {
  return $.command.register({ name: 'village', description: 'Show or hide the village, `watch <name>` to follow one agent, `board` to list the tasks, `meeting [topic]` to read the latest or a named meeting, `sound` to switch sound, `mute` to silence sound and notifications, `still` to switch motion, `view [full|compact|simple]` to pick the view, `lead` to switch lead rules, `stats [file] [--since date]` to tally the run log, `audit-docs` to check the instruction files, `setup` to answer the setup quiz, or `handover` to brief the next lead and compact' })
}

export function registerCommandHooks(on: On) {
  on('command.run', { command: 'village' }, async ($, e) => {
    const [sub = '', ...rest] = e.args.trim().split(/\s+/)
    if (sub === 'watch') {
      const name = rest.join(' ')
      if (!name) return { text: 'Usage: /village watch <name>' }
      const team = await getModel($)
      const agent = ownerOf(team, name)
      if (!agent) return { text: `No agent named "${name}".` }
      await watch($, agent.id)

      return { text: `Watching ${agent.name}.` }
    }
    if (sub === 'board') {
      await openBoard($)

      return { text: 'Board shown.' }
    }
    if (sub === 'meeting') return { text: await showMeeting($, rest.join(' ')) }
    if (sub === 'handover') return handover($, e)
    if (sub === 'setup') return setup($, e.origin)
    if (sub === 'audit-docs') return { text: await auditDocs(docFs($), await stateRoot($)) }
    if (sub === 'stats') {
      const at = rest.indexOf('--since')
      const since = at < 0 ? '' : (rest.splice(at, 2)[1] ?? '')
      if (at >= 0 && !/^\d{4}-\d{2}-\d{2}$/.test(since)) return { text: 'Usage: /village stats [file] [--since YYYY-MM-DD]' }
      const file = rest.join(' ') || statePaths(await stateRoot($), 'local').runlog

      const table = await $.fs.read(file).then(text => statsTable(text, since), () => `No run log at ${file}.`)

      return { text: `${table}\n${await contextLine($)}` }
    }
    if (sub === 'still') {
      const enabled = !(await read($, still))
      await update($, still, () => enabled)

      return { text: enabled ? 'Static mode on.' : 'Static mode off.' }
    }
    if (sub === 'view') {
      const next = await setView($, rest.join(' '))

      return { text: next ? `View: ${next}.` : 'Usage: /village view [full|compact|simple]' }
    }
    if (sub === 'mute') {
      const now = !(await read($, muted))
      await update($, muted, () => now)

      return { text: now ? 'Sound and notifications muted.' : 'Sound and notifications unmuted.' }
    }
    if (sub === 'sound') {
      const now = !(await read($, sound))
      await update($, sound, () => now)

      return { text: now ? 'Sound on.' : 'Sound off.' }
    }
    if (sub === 'lead') return toggleLead($, e.origin)
    if (sub === 'scene') {
      const answer = await sceneCommand($, rest)
      if (answer) return answer
    }
    if (sub !== '') return { text: `Unknown subcommand "${sub}". Use /village, /village watch <name>, /village board, /village meeting, /village sound, /village mute, /village still, /village view, /village lead, /village stats, /village audit-docs, /village setup or /village handover.` }
    if (await read($, villagePlaced)) {
      await $.ui.close({ id: VILLAGE })

      return { text: 'Village hidden.' }
    }

    const opened = await openVillage($)

    return { text: opened.isPlaced ? 'Village shown.' : `The village can't be placed: ${opened.reason}` }
  })
}
