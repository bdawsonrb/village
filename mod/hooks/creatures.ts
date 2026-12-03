import { COLOURS, DESIGNS } from './model'

// Index 0 is the lead's orange. Needs-you, done and failed use the theme's warning, success and error keys, which follow the person's theme.
// The vivid set reads on dark themes and the deep set on light ones. The mid-tones stay for auto and the ANSI themes, whose real colours we can't know.
// Each set keeps its creatures and its CHECKING colour 30 degrees of hue apart, and pink 30 degrees from the theme's error red.
export type Mode = 'vivid' | 'deep' | 'mid'
export type Palette = { creatures: readonly string[]; checking: string }

const PALETTES: Record<Mode, Palette> = {
  vivid: { creatures: ['#E8822E', '#579FEC', '#1AB814', '#9F8FF3', '#EE6ACB', '#14B8A7'], checking: '#CE78F0' },
  deep: { creatures: ['#A66530', '#3777BC', '#2A8627', '#7563D2', '#C63BA1', '#268279'], checking: '#A74BCB' },
  mid: { creatures: ['#D86A19', '#318FD2', '#45995E', '#8C7AE0', '#D96088', '#36978E'], checking: '#C060C0' },
}

export const palette = (mode: Mode) => PALETTES[mode]

export const modeOf = (theme: string): Mode =>
  theme === 'dark' || theme === 'dark-daltonized' ? 'vivid' : theme === 'light' || theme === 'light-daltonized' ? 'deep' : 'mid'

// Three rows of ten cells each, one design per creature index. Index 0 is the lead.
// The eyes fill the middle row so they read as whole holes, and the top rows differ so the designs tell apart without colour.
export const ART: readonly (readonly [string, string, string])[] = [
  ['  ██████  ', '  █ ██ █  ', '▀█▀▀▀▀▀▀█▀'],
  [' ▄██████▄ ', ' ██ ██ ██ ', '▀▀█▀▀▀▀█▀▀'],
  ['█▄▄▄▄▄▄▄▄█', '██ ████ ██', ' █▀█▀▀█▀█ '],
  ['  █▄██▄█  ', ' ██ ██ ██ ', ' ██▀▀▀▀██ '],
  ['  ▄▄▄▄▄▄▀ ', '  █ ██ █  ', '▀▀██▀▀██▀▀'],
  ['  ▄▄▄▄▄▄  ', ' █ ████ █ ', '█▀█▀▀▀▀█▀█'],
]

export const CELL_WIDTH = 14
export const CELL_WIDTH_2X = 24

// A subagent's figure over its caption, and the cell it takes in the apprentice row below the villagers. The apprentice row holds at most APPRENTICE_LINES lines of two rows.
export const CODEX_LOOK = { rows: ['▐█▌', '▀▀▀'], colour: '#E8E4D8', lightColour: '#A89F86', midColour: '#968E77' } as const
export const APPRENTICES = ['▄█▄', '▀ ▀'] as const
export const APPRENTICE_CELL = 24
export const APPRENTICE_LINES = 2
const APPRENTICE_RESERVE = 1 + 2 * APPRENTICE_LINES

// Rows the village can take besides the villagers: the board or harvest card and the rule. Each villager line is the notes, art, name, status and subagent rows.
const BOARD_ROWS = 13
const VILLAGER_ROWS = { 1: 7, 2: 10 } as const
const MAX_DOCK_CARDS = 8

export type Layout = { scale: 1 | 2; perRow: number; cell: number; pad: number; cards: number; apprentices: boolean; treeAt?: number }

// Picks the creature scale, the cell each creature gets and how many cards a board column shows.
// Only a dock grows, and only when 2x wraps the villagers no more than 1x would and still fits the pane's rows.
// A dock wide enough for an apprentice row reserves its rows whether or not a subagent exists, so a spawn never flips the scale. The apprentice row takes the place of each villagers line's subagent row.
// `extra` is rows the harvest card takes beyond the board's, such as the Codex guest strip.
// With `compact` set, the villager row stays at 1x with no apprentice row (subagents read as a count under their parent) and the board shows 4 cards, so a big team takes the rows of a small one.
// With `tree` set, the run's tree takes one more seat in the middle of the first row (`treeAt`). It is as tall as a 2x creature, so it only sits at 2x, and a seat that would not fit the rows is left off. The seat never changes the scale.
export function layout(cols: number, rows: number, placement: 'dock' | 'inline', n: number, tree = false, extra = 0, compact = false): Layout {
  const apprentices = placement === 'dock' && cols >= APPRENTICE_CELL && !compact
  const at = (scale: 1 | 2, count = n) => {
    const perRow = Math.max(1, Math.min(count, Math.floor(cols / (scale === 2 ? CELL_WIDTH_2X : CELL_WIDTH))))
    const lines = Math.ceil(count / perRow)

    return { perRow, lines, height: BOARD_ROWS + extra + lines * (VILLAGER_ROWS[scale] - (apprentices ? 1 : 0)) + lines - 1 + (apprentices ? APPRENTICE_RESERVE : 0) }
  }
  const [one, two] = [at(1), at(2)]
  const scale = placement === 'dock' && !compact && two.lines <= one.lines && two.height <= rows ? 2 : 1
  const seated = tree && scale === 2 ? at(2, n + 1) : undefined
  const seat = seated && seated.height <= rows ? seated : undefined
  const { perRow, height } = seat ?? (scale === 2 ? two : one)
  const min = scale === 2 ? CELL_WIDTH_2X : CELL_WIDTH
  const cell = Math.max(min, Math.floor(cols / perRow))

  return { scale, perRow, cell, pad: Math.floor((cell - min) / 2), apprentices, treeAt: seat && Math.floor(perRow / 2), cards: placement === 'dock' && !compact ? Math.min(MAX_DOCK_CARDS, 4 + Math.max(0, rows - height)) : 4 }
}

// Doubles each pixel of half-block art, so three rows of ten cells become six rows of twenty.
export function grow(art: readonly string[]) {
  const pixels = art.flatMap(row => [Array.from(row, c => c === '█' || c === '▀'), Array.from(row, c => c === '█' || c === '▄')])

  return pixels.map(row => row.map(on => (on ? '██' : '  ')).join(''))
}

// The two eye holes of each design in its middle art row, as 1x columns. At 2x the sockets are columns 2c and 2c+1.
export const EYES: readonly (readonly [number, number])[] = [[3, 6], [3, 6], [2, 7], [3, 6], [3, 6], [2, 7]]

// What fills a design's eye holes. `one` is the 1x glyph, and `two` is the top and bottom row of the 2x socket.
// A colour is a theme key, and none keeps the body colour. A shift moves a 2x hole a column sideways instead of filling it.
export type Eyes = { one: string; two: readonly [string, string]; color?: string; shift?: -1 | 1 }

export const MOODS = {
  open: { one: ' ', two: ['  ', '  '] },
  blink: { one: '█', two: ['██', '██'] },
  lids: { one: '▀', two: ['██', '▄▄'] },
  asks: { one: '●', two: ['▄▄', '▀▀'], color: 'text' },
  bow: { one: '^', two: ['╱╲', '██'] },
  failed: { one: 'x', two: ['╲╱', '╱╲'], color: 'error' },
  left: { one: '▐', two: ['  ', '  '], shift: -1 },
  right: { one: '▌', two: ['  ', '  '], shift: 1 },
  up: { one: '▄', two: ['  ', '██'] },
} as const satisfies Record<string, Eyes>

export type Mood = keyof typeof MOODS

// The happy eyes drawn over a hole. At 2x a creature looking sideways has its hole moved a column, so the cover takes the three cells the move rewrote.
export function happyEyes(scale: 1 | 2, mood: Mood): { dx: number; text: string } {
  if (scale === 1) return { dx: 0, text: MOODS.bow.one }
  const [top, bottom] = MOODS.bow.two
  const shift = (MOODS[mood] as Eyes).shift
  if (shift === -1) return { dx: -1, text: `${top}█\n${bottom}█` }
  if (shift === 1) return { dx: 0, text: `█${top}\n█${bottom}` }

  return { dx: 0, text: MOODS.bow.two.join('\n') }
}

// The speech squares that go in the notes row, right of the head's centre, for a conversation to pass in.
export const SPEECH = { speaker: { one: '▀▀', two: '▀▀▀▀' }, listener: { one: '▄', two: '▄▄' } } as const

export type Seg = { text: string; color?: string }

// Splits each row of a creature into coloured segments, with a mood's glyphs in the eye holes. A segment with no colour takes the body colour.
export function face(rows: readonly string[], design: number, scale: 1 | 2, mood: Mood | Eyes): Seg[][] {
  const eyes: Eyes = typeof mood === 'string' ? MOODS[mood] : mood
  const [a, b] = EYES[design]!
  const first = scale === 2 ? 2 : 1

  return rows.map((row, r) => {
    const at = r - first
    if (at < 0 || at >= scale) return [{ text: row }]
    if (scale === 1) return [{ text: row.slice(0, a) }, { text: eyes.one, color: eyes.color }, { text: row.slice(a + 1, b) }, { text: eyes.one, color: eyes.color }, { text: row.slice(b + 1) }]
    if (eyes.shift) {
      const cells = [...row]
      // A hole at columns s, s+1 moves to s-1, s or s+1, s+2, and the column it left fills.
      const moved = eyes.shift < 0 ? [' ', ' ', '█'] : ['█', ' ', ' ']
      for (const c of [a, b]) cells.splice(eyes.shift < 0 ? 2 * c - 1 : 2 * c, 3, ...moved)

      return [{ text: cells.join('') }]
    }
    const socket = eyes.two[at]!

    return [{ text: row.slice(0, 2 * a) }, { text: socket, color: eyes.color }, { text: row.slice(2 * a + 2, 2 * b) }, { text: socket, color: eyes.color }, { text: row.slice(2 * b + 2) }]
  })
}

if (ART.length < DESIGNS || Object.values(PALETTES).some(p => p.creatures.length < COLOURS)) throw new Error('creatures: too few designs or colours')

// East Asian wide characters and emoji take two columns.
const WIDE = /[\u{1100}-\u{115f}\u{2e80}-\u{a4cf}\u{ac00}-\u{d7a3}\u{f900}-\u{faff}\u{fe30}-\u{fe6f}\u{ff00}-\u{ff60}\u{ffe0}-\u{ffe6}\u{1f300}-\u{1f64f}\u{1f680}-\u{1f6ff}\u{1f7e0}-\u{1f7ff}\u{1f900}-\u{1f9ff}\u{1fa70}-\u{1faff}\u{231a}\u{231b}\u{23e9}-\u{23ec}\u{23f0}\u{23f3}\u{25fd}\u{25fe}\u{2614}\u{2615}\u{2648}-\u{2653}\u{267f}\u{2693}\u{26a1}\u{26aa}\u{26ab}\u{26bd}\u{26be}\u{26c4}\u{26c5}\u{26ce}\u{26d4}\u{26ea}\u{26f2}\u{26f3}\u{26f5}\u{26fa}\u{26fd}\u{2705}\u{270a}\u{270b}\u{2728}\u{274c}\u{274e}\u{2753}-\u{2755}\u{2757}\u{2795}-\u{2797}\u{27b0}\u{27bf}\u{2b1b}\u{2b1c}\u{2b50}\u{2b55}\u{20000}-\u{3fffd}]/u
const cols = (char: string) => (WIDE.test(char) ? 2 : 1)
export const width = (text: string) => Array.from(text).reduce((n, c) => n + cols(c), 0)

// Cuts text to fit room terminal columns, ending in an ellipsis.
export function fit(text: string, room: number) {
  if (width(text) <= room) return text
  let out = ''
  let used = 0
  for (const c of Array.from(text)) {
    if (used + cols(c) > room - 1) break
    out += c
    used += cols(c)
  }

  return room > 0 ? `${out}…` : ''
}

// Cuts text to whole words that fit, or to fit's cut when the whole words would fill less than half the room or end on a bare label like `Fix:`.
export function fitWords(text: string, room: number) {
  if (width(text) <= room) return text
  let out = ''
  for (const word of text.split(' ')) {
    const next = out ? `${out} ${word}` : word
    if (width(next) > room) break
    out = next
  }

  return width(out) * 2 >= room && !out.endsWith(':') ? out : fit(text, room)
}
