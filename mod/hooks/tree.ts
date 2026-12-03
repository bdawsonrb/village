export const TREE_WIDTH = 15
export const TREE_HEIGHT = 6
// The glyph a tree draws its leaves with, so a renderer can colour them apart from the trunk.
export const LEAF = '&'
// The number of growth steps, where the last one is the whole tree.
export const TREE_STEPS = 5

// A small seeded generator, so the same seed always grows the same tree.
function random(seed: number) {
  let a = seed >>> 0

  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// A 32-bit FNV-1a hash of the text.
export function seedOf(text: string): number {
  let h = 0x811c9dc5
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0

  return h
}

type Cell = { ch: string; age: number }

const GROUND = TREE_HEIGHT - 2

// The tree is `TREE_HEIGHT` rows, its last one the pot, and each row is at most `TREE_WIDTH` columns with the trailing spaces trimmed. Step 0 is bare and `TREE_STEPS` is the whole tree.
export function tree(seed: number, step = TREE_STEPS): string[] {
  const rand = random(seed)
  const pick = (n: number) => Math.floor(rand() * n)
  const grid: (Cell | undefined)[][] = Array.from({ length: GROUND + 1 }, () => Array(TREE_WIDTH).fill(undefined))
  const put = (x: number, y: number, ch: string, age: number) => {
    if (x >= 0 && x < TREE_WIDTH && y >= 0 && y <= GROUND && !grid[y]![x]) grid[y]![x] = { ch, age }
  }
  // The trunk is drawn first, so a lobe never covers it. Leaves are added after, and only on empty cells.
  let x = Math.floor(TREE_WIDTH / 2) + pick(3) - 1
  const base = x
  const length = 3 + pick(2)
  const lean = pick(3) - 1
  const branches: { x: number; y: number; dx: number; age: number }[] = []
  let age = 0
  let y = GROUND
  for (let i = 0; i < length; i++) {
    const turn = i === 1 ? lean : 0
    age++
    put(x, y, turn === 0 ? '|' : turn < 0 ? '\\' : '/', age)
    if (i >= 1 && i < length - 1 && rand() < 0.7) branches.push({ x, y, dx: rand() < 0.5 ? -1 : 1, age })
    x += turn
    y--
  }
  const lobes = [{ x, y: y + 1, age: age + 1, wide: true }]
  for (const b of branches.slice(0, 2)) {
    put(b.x + b.dx, b.y - 1, b.dx < 0 ? '\\' : '/', b.age + 1)
    lobes.push({ x: b.x + 2 * b.dx, y: b.y - 1, age: b.age + 2, wide: false })
  }
  const density = 0.6 + rand() * 0.35
  for (const l of lobes) {
    const reach = l.wide ? 2 + pick(3) : 1 + pick(2)
    for (let dy = -2; dy <= 0; dy++) {
      const r = dy === -2 ? reach - 1 : reach
      for (let dx = -r; dx <= r; dx++) if ((dy === -1 && Math.abs(dx) < 2) || rand() < density) put(l.x + dx, l.y + dy, LEAF, l.age - dy + (Math.abs(dx) > 1 ? 1 : 0))
    }
  }
  // A leaf with no neighbour reads as a stray mark, not a leaf.
  for (const [row, ys] of grid.entries())
    for (const [col, c] of ys.entries())
      if (c?.ch === LEAF && ![-1, 0, 1].some(dy => [-1, 0, 1].some(dx => (dx || dy) && grid[row + dy]?.[col + dx]))) grid[row]![col] = undefined

  const last = Math.max(...grid.flat().map(c => c?.age ?? 0), 1)
  const rows = grid.map(row =>
    row
      .map(c => (c && Math.ceil((c.age * TREE_STEPS) / last) <= step ? c.ch : ' '))
      .join('')
      .trimEnd(),
  )

  return [...rows, step > 0 ? ' '.repeat(base - 3) + '\\_____/' : '']
}

// A row split into runs of leaves and of everything else, so a renderer can colour them apart.
export const runs = (row: string) => (row.match(/&+|[^&]+/g) ?? []).map(text => ({ text, leaf: text[0] === LEAF }))
