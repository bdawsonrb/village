import { expect, test } from 'claude-code/testing'

import { TREE_HEIGHT, TREE_STEPS, TREE_WIDTH, LEAF, seedOf, tree } from './tree'

const seeds = Array.from({ length: 200 }, (_, i) => seedOf(`run ${i}`))
const cells = (rows: string[]) => rows.join('').replace(/ /g, '').length

test('the same seed always grows the same tree, and different seeds mostly grow different ones', () => {
  expect(tree(seedOf('a'))).toEqual(tree(seedOf('a')))
  expect(seedOf('a')).not.toBe(seedOf('b'))
  expect(new Set(seeds.map(s => tree(s).join('\n'))).size).toBeGreaterThan(100)
})

test('every row of every tree fits the width, and every tree is the same height with a trunk, leaves and a pot', () => {
  for (const seed of seeds) {
    for (let step = 0; step <= TREE_STEPS; step++) {
      const rows = tree(seed, step)
      expect(rows).toHaveLength(TREE_HEIGHT)
      for (const row of rows) expect(row.length).toBeLessThanOrEqual(TREE_WIDTH)
    }
    const whole = tree(seed).join('\n')
    expect(whole).toContain(LEAF)
    expect(whole).toContain('|')
    expect(whole).toContain('\\_____/')
  }
})

test('a tree grows a step at a time: it starts bare, only adds cells, and ends whole', () => {
  for (const seed of seeds) {
    expect(cells(tree(seed, 0))).toBe(0)
    let before = tree(seed, 0)
    for (let step = 1; step <= TREE_STEPS; step++) {
      const next = tree(seed, step)
      expect(cells(next)).toBeGreaterThanOrEqual(cells(before))
      // A cell drawn at one step is the same cell at the next.
      before.forEach((row, y) => [...row].forEach((ch, x) => ch !== ' ' && expect(next[y]![x]).toBe(ch)))
      before = next
    }
    expect(cells(tree(seed, 1))).toBeLessThan(cells(tree(seed)))
    expect(tree(seed, TREE_STEPS)).toEqual(tree(seed))
  }
})
