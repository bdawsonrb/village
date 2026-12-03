import type { EngineInterface } from 'claude-code'

import type { VillageConfig } from '../types'

export type StatePaths = { plan: string; decisions: string; runlog: string; reviews: string }

// We keep what a folder holds out of the repo. An existing .gitignore is left as it is.
export async function ensureIgnore($: EngineInterface, dir: string) {
  const ignore = `${dir}/.gitignore`
  if (!(await $.fs.exists(ignore))) await $.fs.write(ignore, '*\n')
}

// The lead reads and writes these with its file tools, so it needs no shell check for whether they exist.
export async function ensureState($: EngineInterface, paths: StatePaths) {
  for (const path of Object.values(paths)) if (!(await $.fs.exists(path))) await $.fs.write(path, '')
}

// The caller passes the root it resolved: the repo's, or the session's outside a repo.
export function statePaths(root: string, state: VillageConfig['state']): StatePaths {
  const dir = state === 'local' ? `${root}/.village` : root

  return { plan: `${dir}/PLAN.md`, decisions: `${dir}/DECISIONS.md`, runlog: `${dir}/RUNLOG.md`, reviews: `${dir}/REVIEWS.md` }
}

// The main checkout's root when in a repo, so a worktree session writes where the lead does.
export async function stateRoot($: EngineInterface) {
  return (await $.session.repo())?.root ?? (await $.session.root())
}
