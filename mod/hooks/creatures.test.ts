import { expect, test } from 'claude-code/testing'

import { ART, CELL_WIDTH, CELL_WIDTH_2X, EYES, MOODS, APPRENTICE_CELL, SPEECH, face, fit, fitWords, grow, happyEyes, layout, modeOf, palette, width } from './creatures'
import type { Mood, Seg } from './creatures'

test('fit cuts by terminal columns and never splits an emoji', () => {
  expect(fit('ab😀cd', 4)).toBe('ab…')
  expect(fit('日本語テキスト', 5)).toBe('日本…')
  expect(fit('impl-1', 6)).toBe('impl-1')
})

test('fitWords drops whole words, and cuts a first word that alone does not fit', () => {
  expect(fitWords('screenshot the visible screen', 11)).toBe('screenshot')
  expect(fitWords('you: Which colour', 11)).toBe('you: Which')
  expect(fitWords('you: Approach', 12)).toBe('you: Approa…')
  expect(fitWords('✓ Fix: clicking a second creature', 11)).toBe('✓ Fix: cli…')
  expect(fitWords('resting', 11)).toBe('resting')
  expect(fitWords('supercalifragilistic', 11)).toBe('supercalif…')
})

test('every creature row is ten cells wide, inside its cell, and the top rows tell the designs apart', () => {
  for (const art of ART) for (const row of art) expect({ row, cells: width(row) }).toEqual({ row, cells: 10 })
  expect(CELL_WIDTH).toBeGreaterThanOrEqual(12)
  expect(new Set(ART.map(art => art[0])).size).toBe(ART.length)
})

test('grow doubles the art into six rows of twenty cells', () => {
  expect(grow(ART[0]!)).toEqual([
    '    ████████████    ',
    '    ████████████    ',
    '    ██  ████  ██    ',
    '    ██  ████  ██    ',
    '████████████████████',
    '  ██            ██  ',
  ])
  for (const art of ART) for (const row of grow(art)) expect({ row, cells: width(row) }).toEqual({ row, cells: 20 })
  expect(CELL_WIDTH_2X).toBeGreaterThanOrEqual(20)
})

test('layout spreads the villagers over the pane, and only a dock with room and no extra wrapping grows', () => {
  expect(layout(80, 40, 'dock', 11)).toEqual({ scale: 1, perRow: 5, cell: 16, pad: 1, cards: 6, apprentices: true })
  expect(layout(84, 45, 'dock', 3)).toEqual({ scale: 2, perRow: 3, cell: 28, pad: 2, cards: 8, apprentices: true })
  expect(layout(220, 60, 'dock', 11)).toEqual({ scale: 1, perRow: 11, cell: 20, pad: 3, cards: 8, apprentices: true })
  expect(layout(100, 45, 'dock', 3)).toEqual({ scale: 2, perRow: 3, cell: 33, pad: 4, cards: 8, apprentices: true })
  expect(layout(40, 30, 'inline', 3)).toEqual({ scale: 1, perRow: 2, cell: 20, pad: 3, cards: 4, apprentices: false })
  expect(layout(60, 30, 'inline', 3)).toEqual({ scale: 1, perRow: 3, cell: 20, pad: 3, cards: 4, apprentices: false })
})

test('layout keeps the 14-column cell when there is no room to spread, and never grows inline or into a short pane', () => {
  expect(layout(14, 20, 'dock', 1)).toEqual({ scale: 1, perRow: 1, cell: 14, pad: 0, cards: 4, apprentices: false })
  expect(layout(10, 20, 'dock', 2)).toEqual({ scale: 1, perRow: 1, cell: 14, pad: 0, cards: 4, apprentices: false })
  expect(layout(100, 45, 'inline', 3).scale).toBe(1)
  expect(layout(100, 26, 'dock', 3).scale).toBe(1)
  expect(layout(100, 27, 'dock', 3).scale).toBe(2)
  // Two big creatures would stack in 40 columns where two small ones sit side by side.
  expect(layout(40, 60, 'dock', 2)).toMatchObject({ scale: 1, perRow: 2, cell: 20 })
})

test('layout seats the tree in the middle of the first row, only at 2x and only when its row fits, and never changes the scale', () => {
  const at = (cols: number, rows: number, n: number) => layout(cols, rows, 'dock', n, true)
  expect(at(100, 45, 1)).toMatchObject({ scale: 2, perRow: 2, treeAt: 1 })
  expect(at(100, 45, 2)).toMatchObject({ scale: 2, perRow: 3, treeAt: 1 })
  expect(at(130, 45, 4)).toMatchObject({ scale: 2, perRow: 5, treeAt: 2 })
  expect(at(130, 45, 5)).toMatchObject({ scale: 2, perRow: 5, treeAt: 2 })
  // Six seats at 2x take two lines, which needs 37 rows. Short of that the villager row stays at 2x without the tree.
  expect(at(130, 36, 5)).toMatchObject({ scale: 2, perRow: 5, treeAt: undefined })
  expect(at(130, 37, 5).treeAt).toBe(2)
  expect(layout(130, 45, 'dock', 5, false).treeAt).toBeUndefined()
  expect(layout(100, 45, 'inline', 2, true).treeAt).toBeUndefined()
  expect(at(100, 20, 2).treeAt).toBeUndefined()
  expect(at(100, 45, 5)).toMatchObject({ scale: 1, treeAt: undefined })
})

test('layout shows four cards inline, and up to eight in a dock as spare rows allow', () => {
  expect(layout(100, 20, 'dock', 1).cards).toBe(4)
  expect(layout(100, 24, 'dock', 1).cards).toBe(4)
  expect(layout(100, 25, 'dock', 1).cards).toBe(5)
  expect(layout(100, 26, 'dock', 1).cards).toBe(6)
  expect(layout(100, 60, 'dock', 1).cards).toBe(8)
  expect(layout(100, 60, 'inline', 1).cards).toBe(4)
})

test('only a dock at least one apprentice cell wide has an apprentice row', () => {
  const rules = ([[100, 'dock'], [APPRENTICE_CELL, 'dock'], [APPRENTICE_CELL - 1, 'dock'], [100, 'inline']] as const).map(([cols, at]) => layout(cols, 60, at, 1).apprentices)
  expect(rules).toEqual([true, true, false, false])
})

const plain = (rows: Seg[][]) => rows.map(row => row.map(seg => seg.text).join(''))

test('every design has its eye holes at EYES in the middle row, and nowhere else in it', () => {
  expect(EYES).toHaveLength(ART.length)
  ART.forEach((art, d) => {
    const holes = [...art[1]].flatMap((c, i) => (c === ' ' && art[1][i - 1] === '█' && art[1][i + 1] === '█' ? [i] : []))
    expect({ d, holes }).toEqual({ d, holes: [...EYES[d]!] })
  })
})

test('a mood changes only the eye cells, at both scales, and never the top row', () => {
  for (const [d, art] of ART.entries()) {
    for (const scale of [1, 2] as const) {
      const base = scale === 2 ? grow(art) : [...art]
      const first = scale === 2 ? 2 : 1
      const cells = EYES[d]!.flatMap(c => (scale === 2 ? [2 * c - 1, 2 * c, 2 * c + 1, 2 * c + 2] : [c]))
      for (const mood of Object.keys(MOODS) as Mood[]) {
        const rows = plain(face(base, d, scale, mood))
        rows.forEach((row, r) => {
          const changed = [...row].flatMap((c, i) => (c === [...base[r]!][i] ? [] : [i]))
          const allowed = r >= first && r < first + scale ? cells : []
          expect({ d, scale, mood, r, outside: changed.filter(i => !allowed.includes(i)) }).toEqual({ d, scale, mood, r, outside: [] })
          expect(width(row)).toBe(width(base[r]!))
        })
      }
    }
  }
})

test('face puts a mood glyph in each eye with its colour, and the body colour where it has none', () => {
  const eyes = (mood: Mood, scale: 1 | 2) => face(scale === 2 ? grow(ART[1]!) : ART[1]!, 1, scale, mood).flat().filter(seg => seg.color)
  expect(eyes('open', 1)).toEqual([])
  expect(eyes('lids', 1)).toEqual([])
  expect(eyes('asks', 1)).toEqual([{ text: '●', color: 'text' }, { text: '●', color: 'text' }])
  expect(eyes('failed', 1)).toEqual([{ text: 'x', color: 'error' }, { text: 'x', color: 'error' }])
  expect(eyes('failed', 2).map(seg => seg.text)).toEqual(['╲╱', '╲╱', '╱╲', '╱╲'])
  expect(plain(face(ART[1]!, 1, 1, 'lids'))).toEqual([' ▄██████▄ ', ' ██▀██▀██ ', '▀▀█▀▀▀▀█▀▀'])
  expect(plain(face(grow(ART[1]!), 1, 2, 'lids'))[2]).toBe('  ████████████████  ')
  expect(plain(face(grow(ART[1]!), 1, 2, 'lids'))[3]).toBe('  ████▄▄████▄▄████  ')
})

test('a look moves the 2x hole a column and fills the one it left, and takes a half block at 1x', () => {
  expect(plain(face(grow(ART[1]!), 1, 2, 'left')).slice(2, 4)).toEqual(['  ███  ████  █████  ', '  ███  ████  █████  '])
  expect(plain(face(grow(ART[1]!), 1, 2, 'right')).slice(2, 4)).toEqual(['  █████  ████  ███  ', '  █████  ████  ███  '])
  expect(plain(face(ART[1]!, 1, 1, 'left'))[1]).toBe(' ██▐██▐██ ')
  expect(plain(face(ART[1]!, 1, 1, 'right'))[1]).toBe(' ██▌██▌██ ')
})

test('a custom pair of eyes is drawn like a mood, and the speech squares fit the sprite beside the head', () => {
  expect(plain(face(ART[0]!, 0, 1, { one: '·', two: ['  ', '  '] }))[1]).toBe('  █·██·█  ')
  expect(SPEECH.speaker.one.length + 6).toBeLessThanOrEqual(10)
  expect(SPEECH.speaker.two.length + 12).toBeLessThanOrEqual(20)
})

// WCAG relative luminance and contrast ratio.
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255

    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]

  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]

  return (hi + 0.05) / (lo + 0.05)
}

const hue = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number]
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4

  return (h * 60 + 360) % 360
}

// Each set's worst case is its own background: white for the deep set, the dark terminal's for vivid, and both for the mid-tones.
const READS = [
  { mode: 'vivid', on: ['#1E1E1E'], min: 4.5 },
  { mode: 'deep', on: ['#FFFFFF'], min: 4.5 },
  { mode: 'mid', on: ['#FFFFFF', '#1E1E1E'], min: 3 },
] as const

// The dark and light themes' error reds, as Claude Code draws them (approximate, confirmed in the rig).
const ERRORS = { vivid: '#FF6B80', deep: '#AB2B3F' } as const

const apart = (a: string, b: string) => {
  const d = Math.abs(hue(a) - hue(b))

  return Math.min(d, 360 - d)
}

test('every colour of each set reads on the backgrounds it is for', () => {
  for (const { mode, on, min } of READS) {
    const { creatures, checking } = palette(mode)
    for (const colour of [...creatures, checking]) {
      for (const bg of on) expect({ mode, colour, bg, ok: contrast(colour, bg) >= min }).toEqual({ mode, colour, bg, ok: true })
    }
  }
})

test('the mid-tones also read at 4.5 on the dark background', () => {
  for (const colour of [...palette('mid').creatures, palette('mid').checking]) expect(contrast(colour, '#1E1E1E')).toBeGreaterThanOrEqual(4.5)
})

test('the creature colours and the CHECKING colour are at least 30 degrees of hue apart in every set', () => {
  for (const mode of ['vivid', 'deep', 'mid'] as const) {
    const { creatures, checking } = palette(mode)
    for (const a of [...creatures, checking]) {
      for (const b of [...creatures, checking]) {
        if (a !== b) expect({ mode, a, b, ok: apart(a, b) >= 30 }).toEqual({ mode, a, b, ok: true })
      }
    }
  }
})

test('the pink creature is at least 30 degrees of hue from the theme error red on dark and light', () => {
  for (const mode of ['vivid', 'deep'] as const) expect(apart(palette(mode).creatures[4]!, ERRORS[mode])).toBeGreaterThanOrEqual(30)
})

test('each theme value picks its set, and auto and the ANSI themes keep the mid-tones', () => {
  const picked = Object.fromEntries(['auto', 'dark', 'light', 'dark-daltonized', 'light-daltonized', 'dark-ansi', 'light-ansi', 'unknown'].map(t => [t, modeOf(t)]))
  expect(picked).toEqual({ auto: 'mid', dark: 'vivid', light: 'deep', 'dark-daltonized': 'vivid', 'light-daltonized': 'deep', 'dark-ansi': 'mid', 'light-ansi': 'mid', unknown: 'mid' })
  expect(palette('mid').creatures).toEqual(['#D86A19', '#318FD2', '#45995E', '#8C7AE0', '#D96088', '#36978E'])
  expect(palette('mid').checking).toBe('#C060C0')
})

test('happyEyes covers the three columns a looking creature rewrote, and is the plain glyph at 1x', () => {
  expect(happyEyes(1, 'right')).toEqual({ dx: 0, text: '^' })
  expect(happyEyes(2, 'open')).toEqual({ dx: 0, text: '╱╲\n██' })
  expect(happyEyes(2, 'up')).toEqual({ dx: 0, text: '╱╲\n██' })
  expect(happyEyes(2, 'left')).toEqual({ dx: -1, text: '╱╲█\n███' })
  expect(happyEyes(2, 'right')).toEqual({ dx: 0, text: '█╱╲\n███' })
})

test('compact keeps a dock at 1x with no apprentices and 4 cards, whatever the room', () => {
  expect(layout(84, 45, 'dock', 3, false, 0, true)).toEqual({ scale: 1, perRow: 3, cell: 28, pad: 7, cards: 4, apprentices: false })
  expect(layout(220, 60, 'dock', 11, false, 0, true)).toEqual({ scale: 1, perRow: 11, cell: 20, pad: 3, cards: 4, apprentices: false })
  expect(layout(60, 30, 'inline', 3, false, 0, true)).toEqual(layout(60, 30, 'inline', 3))
})
