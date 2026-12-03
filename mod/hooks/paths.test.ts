import { expect, test } from 'claude-code/testing'

import { ensureIgnore, ensureState, statePaths } from './paths'

// The test body's `$` has no fs noun, so ensureIgnore and ensureState get just the two calls they make.
function fakeFs(exists: string[] = []) {
  const written: Record<string, string> = {}
  const $ = {
    fs: {
      exists: async (path: string) => exists.includes(path) || path in written,
      write: async (path: string, text: string) => {
        written[path] = text
      },
    },
  }

  return { $: $ as never, written }
}

test('repo maps the four files to the root', () => {
  expect(statePaths('/main', 'repo')).toEqual({
    plan: '/main/PLAN.md',
    decisions: '/main/DECISIONS.md',
    runlog: '/main/RUNLOG.md',
    reviews: '/main/REVIEWS.md',
  })
})

test('local maps the four files under .village in the root', () => {
  expect(statePaths('/main', 'local')).toEqual({
    plan: '/main/.village/PLAN.md',
    decisions: '/main/.village/DECISIONS.md',
    runlog: '/main/.village/RUNLOG.md',
    reviews: '/main/.village/REVIEWS.md',
  })
})

test('ensureIgnore writes * into a folder with no .gitignore', async () => {
  const { $, written } = fakeFs()

  await ensureIgnore($, '/main/.village')

  expect(written).toEqual({ '/main/.village/.gitignore': '*\n' })
})

test('ensureIgnore leaves an existing .gitignore as it is', async () => {
  const { $, written } = fakeFs(['/main/.village/.gitignore'])

  await ensureIgnore($, '/main/.village')

  expect(written).toEqual({})
})

test('ensureState writes each missing state file empty and leaves an existing one as it is', async () => {
  const { $, written } = fakeFs(['/main/.village/PLAN.md'])

  await ensureState($, statePaths('/main', 'local'))

  expect(written).toEqual({ '/main/.village/DECISIONS.md': '', '/main/.village/RUNLOG.md': '', '/main/.village/REVIEWS.md': '' })
})

test('ensureIgnore writes the .gitignore once across two calls', async () => {
  const { $, written } = fakeFs()

  await ensureIgnore($, '/main/.village')
  await ensureIgnore($, '/main/.village')

  expect(Object.keys(written)).toEqual(['/main/.village/.gitignore'])
})
