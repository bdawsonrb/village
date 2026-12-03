import { expect, test } from 'claude-code/testing'

import { alwaysOnTokens, auditDocs, estimateTokens, type DocFs } from './auditdocs'

function fakeFs(files: Record<string, string>, links: string[] = []): DocFs {
  const names = Object.keys(files)
  const dirs = new Set<string>()
  for (const name of names) for (let at = name.lastIndexOf('/'); at > 0; at = name.lastIndexOf('/', at - 1)) dirs.add(name.slice(0, at))

  return {
    read: async path => files[path] ?? Promise.reject(new Error('missing')),
    exists: async path => path in files || dirs.has(path),
    list: async path => [
      ...new Set(
        [...names, ...dirs]
          .filter(n => n.startsWith(`${path}/`) && !n.slice(path.length + 1).includes('/'))
          .map(n => n.slice(path.length + 1)),
      ),
    ].map(name => ({ name, kind: links.includes(`${path}/${name}`) ? ('other' as const) : `${path}/${name}` in files ? ('file' as const) : ('dir' as const) })),
  }
}

test('tokens are estimated at four characters each, rounded up', () => {
  expect(estimateTokens('')).toBe(0)
  expect(estimateTokens('abcde')).toBe(2)
})

test('the audit reports size and tokens for each instruction file, nested ones included', async () => {
  const fs = fakeFs({ '/r/CLAUDE.md': 'one\ntwo\n', '/r/pkg/AGENTS.md': 'x'.repeat(40), '/r/node_modules/a/CLAUDE.md': 'skip' })
  const out = await auditDocs(fs, '/r')
  expect(out).toContain('CLAUDE.md  2 lines  ~2 tokens')
  expect(out).toContain('pkg/AGENTS.md  1 lines  ~10 tokens')
  expect(out).not.toContain('node_modules')
})

test('an @ import is followed, so a stub is not read as empty', async () => {
  const fs = fakeFs({ '/r/CLAUDE.md': '@AGENTS.md\n', '/r/AGENTS.md': 'Real rules live here, with `scripts/gone.sh` named.\n', '/r/scripts/keep.sh': '' })
  const out = await auditDocs(fs, '/r')
  expect(out).toContain('AGENTS.md  1 lines')
  expect(out).toContain('imported from CLAUDE.md')
  expect(out).toContain('AGENTS.md: scripts/gone.sh')
})

test('a missing import is reported and an import inside a code span is ignored', async () => {
  const fs = fakeFs({ '/r/CLAUDE.md': '@docs/missing.md\nUse `@types/node` here.\n```\n@fenced.md\n```\n' })
  const out = await auditDocs(fs, '/r')
  expect(out).toContain('CLAUDE.md: docs/missing.md (import)')
  expect(out).not.toContain('types/node')
  expect(out).not.toContain('fenced')
})

test('named paths and commands that do not exist are listed, and ones that do are not', async () => {
  const fs = fakeFs({
    '/r/CLAUDE.md': 'See `PLAN.md`, `docs/gone.md:12`, `scripts/rig shot x.png`, `scripts/nope run`, `make qa`, `make nope`, `npm run lint`, `npm run nope`, `mod/hooks/*.ts`, `model.py`, `design/x.py`, `https://a.b/c.md`, `git status`.\n',
    '/r/PLAN.md': '', '/r/docs/other.md': '',
    '/r/scripts/rig': '',
    '/r/Makefile': 'qa:\n\ttrue\n',
    '/r/package.json': '{"scripts":{"lint":"x"}}',
  })
  const out = await auditDocs(fs, '/r')
  const missing = out.split('\n').filter(l => l.startsWith('CLAUDE.md: '))
  expect(missing).toEqual(['CLAUDE.md: docs/gone.md', 'CLAUDE.md: scripts/nope', 'CLAUDE.md: make nope', 'CLAUDE.md: npm run nope'])
})

test('a line repeated across files is reported, and one repeated inside a file is not', async () => {
  const same = 'Commit messages are a single concise line.'
  const fs = fakeFs({ '/r/CLAUDE.md': `${same}\n${same}\nshort\n`, '/r/AGENTS.md': `${same}\nshort\n` })
  const out = await auditDocs(fs, '/r')
  expect(out).toContain(`${same} (AGENTS.md, CLAUDE.md)`)
  expect(out).not.toContain('short (')
})

test('a clean repo reports none found', async () => {
  const out = await auditDocs(fakeFs({ '/r/CLAUDE.md': 'plain\n' }), '/r')
  expect(out).toContain('Missing paths and commands: none')
  expect(out).toContain('Duplicated lines: none')
})

test('a repo with no instruction files says so', async () => {
  expect(await auditDocs(fakeFs({ '/r/src/a.ts': '' }), '/r')).toBe('No CLAUDE.md or AGENTS.md found under /r.')
})

test('always-on tokens count the root CLAUDE.md with its imports, not nested files', async () => {
  const fs = fakeFs({ '/r/CLAUDE.md': '@AGENTS.md\nabcd', '/r/AGENTS.md': 'x'.repeat(8), '/r/pkg/CLAUDE.md': 'x'.repeat(400) })
  expect(await alwaysOnTokens(fs, '/r')).toBe(estimateTokens('@AGENTS.md\nabcd') + 2)
})

test('an import followed by a period resolves, and a package scope is not an import', async () => {
  const fs = fakeFs({ '/r/CLAUDE.md': 'See @docs/guide.md. Also @types/node and @scope/pkg.\n', '/r/docs/guide.md': 'guide\n' })
  expect(await auditDocs(fs, '/r')).toContain('Missing paths and commands: none')
})

test('a symlinked instruction file is found, and make flags and multi-target rules are read', async () => {
  const fs = fakeFs({ '/r/CLAUDE.md': 'Run `make -C sub lint` or `make test`.\n', '/r/Makefile': 'all test: build\n\ttrue\n' }, ['/r/CLAUDE.md'])
  const out = await auditDocs(fs, '/r')
  expect(out).toContain('CLAUDE.md  1 lines')
  expect(out).toContain('Missing paths and commands: none')
})

test('a symlinked instruction file with no target is reported as a broken link', async () => {
  const base = fakeFs({ '/r/AGENTS.md': 'ok\n' })
  const fs = { ...base, list: async (path: string) => [...(await base.list(path)), { name: 'CLAUDE.md', kind: 'other' as const }] }
  const out = await auditDocs(fs, '/r')
  expect(out).toContain('CLAUDE.md is a broken link')
  expect(out).toContain('AGENTS.md  1 lines')
})

test('a line of punctuation repeated across files is not a duplicate', async () => {
  const rule = '-'.repeat(40)
  const out = await auditDocs(fakeFs({ '/r/CLAUDE.md': `${rule}\n`, '/r/AGENTS.md': `${rule}\n` }), '/r')
  expect(out).toContain('Duplicated lines: none')
})
