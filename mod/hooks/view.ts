import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { ViewMode } from '../types'
import { VIEWS, getConfig } from './config'

// The person's choice for this session, which wins over the config's `view` once set.
const chosen = atom({ plugin: 'village', key: 'view' } as const, null as ViewMode | null)

export async function currentView($: EngineInterface): Promise<ViewMode> {
  return (await read($, chosen)) ?? (await getConfig($)).view
}

// A bare `/village view` takes the next view in order, wrapping round.
export async function setView($: EngineInterface, name: string): Promise<ViewMode | undefined> {
  const next = name ? VIEWS.find(v => v === name) : VIEWS[(VIEWS.indexOf(await currentView($)) + 1) % VIEWS.length]
  if (next) await update($, chosen, () => next)

  return next
}
