import type { On } from 'claude-code'

import { LEAD } from './model'
import { getModel } from './team'

export function registerCutoff(on: On) {
  // Claude Code continues by itself after a max_tokens step, so only the last step of a turn says if the reply was cut off.
  const lastStop = new Map<string, string | null>()

  on('turn.step', async function* ($, e, next) {
    const r = yield* next(e)
    lastStop.set(e.agentId ?? LEAD, r.stopReason)

    return r
  })

  // A matcher is needed because team.ts already hooks turn.complete unmatched. It lists every reason so no turn end leaves an entry behind, and only an answer logs.
  on('turn.complete', { reason: ['answer', 'aborted', 'refusal', 'error'] }, async ($, e, next) => {
    const id = e.agentId ?? LEAD
    const stop = lastStop.get(id)
    lastStop.delete(id)
    if (e.reason === 'answer' && stop === 'max_tokens') {
      const name = (await getModel($)).agents[id]?.name ?? id
      $.ui.log(`${name}'s reply was cut off (max_tokens)`)
    }

    return next(e)
  })
}
