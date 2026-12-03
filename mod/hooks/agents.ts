import type { EngineInterface } from 'claude-code'

import { getConfig, oneModel } from './config'

const TYPES = [
  { name: 'implementer', description: 'Builds one task on its own branch, test first, and opens a PR. Spawn it with a `name`.', tools: ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Glob', 'Skill'] },
  { name: 'code-reviewer', description: 'Reviews a PR or diff for real bugs, security issues and needless complexity.', tools: ['Read', 'Grep', 'Glob', 'Bash', 'Skill', 'Agent'] },
] as const

export const IMPLEMENTERS = ['implementer', 'village:implementer']

// The registered models: one model for both types, else sonnet or haiku implementers beside opus reviewers.
function typeModel(models: string, name: string) {
  const one = oneModel(models)
  if (one) return one
  if (name === 'code-reviewer') return 'opus'
  return models === 'haiku-first' ? 'haiku' : 'sonnet'
}

// Registers the mod's agent types. A registered name is replaced, so a reload leaves one of each.
// The config is already loaded. The Codex section, wrapper's path and implementer's codex.md are added only when review.codex is on.
// codex.md is inlined because a read of the plugin folder asks the person in other projects.
export async function registerAgents($: EngineInterface) {
  const root = $.plugin.root
  const config = await getConfig($)
  const codex = config.review.codex
  const read = (file: string) => $.fs.read(`${root}/protocol/agents/${file}.md`)
  const codexProtocol = codex ? await $.fs.read(`${root}/protocol/codex.md`) : ''
  for (const { name, ...rest } of TYPES) {
    const parts = [await read(name)]
    if (codex) parts.push(await read(`${name}-codex`))
    if (codex && name === 'implementer') parts.push(codexProtocol)
    const prompt = parts.join('').replaceAll('{{codex}}', `${root}/bin/codex`).replaceAll('<plugin root>', root)
    await $.agent.register({ name, prompt, ...rest, model: typeModel(config.models, name) })
  }
}
