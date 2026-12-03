import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Team } from '../types'
import { registerAgents } from './agents'
import { registerBand } from './band'
import { dropLeavers, registerChannel, registerChannelTools } from './channel'
import { registerCommands, syncPlaced } from './commands'
import { loadConfig } from './config'
import { registerLeadRules } from './leadrules'
import { dropCodexLeavers, registerCodex, startCodex } from './codex'
import { cueReact, registerCues } from './cues'
import { registerCutoff } from './cutoff'
import { registerDoneCheck } from './donecheck'
import { registerHandover } from './handover'
import { registerLean } from './lean'
import { registerLoop } from './loop'
import { motionReact, registerMotion, startMotion } from './motion'
import { registerMeeting } from './meeting'
import { registerRunlog } from './runlog'
import { APPROVAL_ASK, registerSafety } from './safety'
import { holding, registerScene, rearmScene } from './scene'
import { registerAgentView } from './agentview'
import { registerSpawnCheck } from './spawncheck'
import { registerVillage, villageReact } from './village'
import { loadTheme, registerTheme } from './theme'
import { LEAD } from './model'
import { registerWatchdog, startWatchdog } from './watchdog'
import { PERMISSION_GRACE_MS, endOutage, getModel, logOnce, raisePermission, registerTeam, startTeam, tickTeam, waiting } from './team'

// A write made from a timer never reaches this mod's own state.set hooks, so a timer hands its change
// to each reaction itself. The village goes first, so motion sees a village it just opened.
async function react($: EngineInterface, prev: Team, next: Team) {
  await villageReact($, prev, next)
  await motionReact($, prev, next)
  await cueReact($, prev, next)
}

async function rosterTick($: EngineInterface) {
  try {
    // A timer's writes skip this mod's own state.set hooks, so a scene's hold can't rewrite them and the tick stands down.
    if (holding()) return
    // The flag is written from a timer, so motion's state.set hook doesn't see it and the tick starts or stops motion itself.
    if (await syncPlaced($)) await startMotion($)
    const change = await tickTeam($)
    if (change) await react($, change.prev, change.next)
    await dropLeavers($)
    await dropCodexLeavers($, change?.next ?? await getModel($))
    endOutage()
  } catch (err) {
    logOnce($, 'roster tick failed', err)
  }
}

// No hook sees the mode directly. Classic hooks carry permission_mode but another plugin can answer them first,
// so we take it from the spawn event, which names the parent's mode. Until a spawn is seen the mode is unknown.
// shortcut: the mode is the last spawn's, so a switch without a spawn goes unseen until the next spawn, upgrade if an engine event reports mode changes.
const permissionMode = atom({ plugin: 'village', key: 'permissionMode' } as const, '')
// In these modes the classifier or the mode settles asks, so no dialog waits for the person. The approvals guard's ask still does, and a hook above it sees that ask by its reason.
const NO_DIALOG = ['auto', 'dontAsk', 'bypassPermissions']

export const register: Register = on => {
  // Ahead of every other state.set hook, so each sees the scene's value.
  registerScene(on)
  on('agent.spawn', async ($, e, next) => {
    // A spawn inside a teammate names that teammate's mode, not the lead's.
    if (e.parentAgentId !== undefined) return next(e)
    const mode = e.permissionMode ?? ''
    const wasPaused = NO_DIALOG.includes(await read($, permissionMode))
    await update($, permissionMode, () => mode)
    if (NO_DIALOG.includes(mode) !== wasPaused) {
      $.ui.log(wasPaused ? 'permission items resumed' : 'permission items paused in auto mode')
    }

    return next(e)
  })
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await rearmScene($)
    await $.env.set('CLAUDE_CODE_ENABLE_TODO_TOOLS', '1')
    await startCodex($)
    await registerCommands($)
    await loadConfig($)
    await registerAgents($).catch(err => logOnce($, 'agent types not registered', err))
    await loadTheme($)
    $.clock.every(1000, () => void rosterTick($))
    await startTeam($)
    await startWatchdog($)
    await startMotion($)
    await registerChannelTools($).catch(err => logOnce($, 'meeting tools not registered', err))

    return started
  })
  // Ahead of the team and lead rules hooks, so it sees the result a verify the lead rules answer themselves.
  registerRunlog(on)
  // Ahead of the hooks that answer a tool call without next, such as the meeting tools, so it sees every call.
  registerWatchdog(on)
  registerTeam(on)
  // tool.check reaches every plugin's chain, unlike the classic PermissionRequest hook another plugin can answer first.
  // It fires before the mode settles an ask, so the item waits out a grace period and shows only if the call is still open.
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    const id = e.tool_use_id
    if (id && verdict.decision === 'ask' && e.approver !== 'host' && e.tool !== 'AskUserQuestion') {
      waiting.add(id)
      const input = e.input as { command?: unknown; file_path?: unknown; url?: unknown }
      const detail = String(input.command ?? input.file_path ?? input.url ?? '').split('\n')[0]
      $.clock.after(PERMISSION_GRACE_MS, async () => {
        if ((NO_DIALOG.includes(await read($, permissionMode)) && !verdict.reason?.startsWith(APPROVAL_ASK)) || holding()) return
        const change = await raisePermission($, id, e.agentId ?? LEAD, detail ? `${e.tool}: ${detail}` : e.tool)
        if (change) await react($, change.prev, change.next)
      })
    }

    return verdict
  })
  registerTheme(on)
  registerVillage(on)
  registerBand(on)
  registerAgentView(on)
  registerMeeting(on)
  registerCues(on)
  registerCutoff(on)
  registerMotion(on)
  registerLeadRules(on)
  registerHandover(on)
  registerLean(on)
  registerLoop(on)
  registerSpawnCheck(on)
  registerDoneCheck(on)
  registerChannel(on)
  registerCodex(on)
  registerSafety(on)
}
