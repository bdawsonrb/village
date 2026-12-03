import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import { CODEX_LOOK, modeOf, palette } from './creatures'

const theme = atom({ plugin: 'village', key: 'theme' } as const, 'auto')

// Reads the theme row into the held theme. An engine that can't list its settings leaves the mid-tones.
export async function loadTheme($: EngineInterface) {
  const rows = await $.config.list().catch(() => [])
  await update($, theme, () => String(rows.find(row => row.key === 'theme')?.value ?? 'auto'))
}

export async function getPalette($: EngineInterface) {
  return palette(modeOf(await read($, theme)))
}

export async function codexColour($: EngineInterface) {
  const mode = modeOf(await read($, theme))

  return mode === 'vivid' ? CODEX_LOOK.colour : mode === 'deep' ? CODEX_LOOK.lightColour : CODEX_LOOK.midColour
}

export function registerTheme(on: On) {
  on('config.set', async ($, e, next) => {
    const ran = await next(e)
    if (e.key === 'theme' && ran.value !== undefined) await update($, theme, () => String(ran.value))

    return ran
  })
}
