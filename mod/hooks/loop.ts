import type { On } from 'claude-code'

export const LOOP_AT = 5
const SHOWN = 60

const waits = (e: { tool: string; command?: unknown }) => e.tool === 'Bash' && typeof e.command === 'string' && (/^\s*sleep\b/.test(e.command) || e.command.includes('--watch'))

export const loopLine = (name: string, tool: string, input: string) => `village: ${name} repeated ${tool} ${LOOP_AT} times: ${input.length > SHOWN ? `${input.slice(0, SHOWN)}...` : input}`

export function registerLoop(on: On) {
  // Per agent, the last call and how many times in a row it has been made. The lead has no agent id.
  const runs = new Map<string, { key: string; count: number }>()

  // The matcher covers every tool, since the engine allows only one unmatched tool.call handler.
  on('tool.call', { tool: /./ }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || waits(e as never)) return ran
    const { tool, tool_use_id, agentId, requestMeta, ...input } = e as { tool: string; tool_use_id?: unknown; agentId?: string; requestMeta?: unknown; [field: string]: unknown }
    const key = JSON.stringify([tool, input])
    const id = agentId ?? ''
    const count = runs.get(id)?.key === key ? runs.get(id)!.count + 1 : 1
    runs.set(id, { key, count })
    if (count !== LOOP_AT) return ran
    const name = agentId === undefined ? 'lead' : ((await $.agent.list().catch(() => [])).find(info => info.id === agentId)?.name ?? agentId)
    const shown = typeof input.command === 'string' ? input.command : JSON.stringify(input)
    $.ui.log(loopLine(name, tool, shown))

    return ran
  })
}
