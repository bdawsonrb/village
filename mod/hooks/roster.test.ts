import { expect, test } from 'claude-code/testing'

import { rosterColumns } from './roster'

test('a wide pane keeps every column, and a narrower one drops the model, then the tokens', () => {
  expect(rosterColumns(80, 8)).toEqual({ name: 8, word: 12, task: 42, tokens: true, model: true })
  expect(rosterColumns(52, 8)).toMatchObject({ tokens: true, model: true, task: 14 })
  expect(rosterColumns(46, 8)).toMatchObject({ tokens: true, model: false, task: 15 })
  expect(rosterColumns(40, 8)).toMatchObject({ tokens: false, model: false, task: 18 })
})

test('a very narrow pane shrinks the name and the state word but keeps them, and the task takes what is left', () => {
  expect(rosterColumns(28, 12)).toEqual({ name: 6, word: 10, task: 10, tokens: false, model: false })
  expect(rosterColumns(20, 12)).toEqual({ name: 4, word: 10, task: 4, tokens: false, model: false })
  expect(rosterColumns(10, 12).task).toBe(0)
})

test('down to 21 columns the task keeps room for the gone mark by shrinking the name', () => {
  expect(rosterColumns(24, 12)).toEqual({ name: 6, word: 10, task: 6, tokens: false, model: false })
  expect(rosterColumns(21, 12)).toEqual({ name: 4, word: 10, task: 5, tokens: false, model: false })
})
