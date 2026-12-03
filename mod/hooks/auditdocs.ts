// A read-only audit of a project's instruction files. It never writes, since generated instruction files cost tokens and don't help.
export type DocFs = {
  read: (path: string) => Promise<string>
  exists: (path: string) => Promise<boolean>
  list: (path: string) => Promise<{ name: string; kind: 'file' | 'dir' | 'other' }[]>
}

type Doc = { path: string; text: string; importedFrom?: string }

const NAMES = ['CLAUDE.md', 'AGENTS.md']
const SKIP = new Set(['node_modules'])
const MAX_DEPTH = 5
const MIN_DUPLICATE = 20
const EXTENSIONS = /\.(md|ts|tsx|js|json|ya?ml|toml|sh|py|txt)$/

export const estimateTokens = (text: string) => Math.ceil(text.length / 4)
const lineCount = (text: string) => text.split('\n').filter((l, i, all) => i < all.length - 1 || l !== '').length
const dirOf = (path: string) => path.slice(0, path.lastIndexOf('/'))

// Normalises `a/./b` and `a/../b` so an import's path compares equal to a discovered one.
function resolve(base: string, rel: string) {
  const parts = rel.startsWith('/') ? [] : base.split('/')
  for (const part of rel.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '.' && part !== '') parts.push(part)
  }

  return parts.join('/') || '/'
}

// Lines outside code fences, with each inline code span cut out, paired with the spans.
function prose(text: string) {
  let fenced = false
  const lines: { line: string; spans: string[]; bare: string }[] = []
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced) continue
    const spans = [...line.matchAll(/`([^`]+)`/g)].map(m => m[1]!)
    lines.push({ line, spans, bare: line.replace(/`[^`]*`/g, ' ') })
  }

  return lines
}

function importsOf(text: string) {
  return prose(text).flatMap(({ bare }) => [...bare.matchAll(/(?:^|\s)@([\w./-]+)/g)].map(m => m[1]!.replace(/[.,;:)]+$/, '')).filter(p => EXTENSIONS.test(p) || /^\.{1,2}\//.test(p)))
}

async function discover(fs: DocFs, dir: string, depth = 0): Promise<string[]> {
  const entries = await fs.list(dir).catch(() => [])
  const found = entries.filter(e => e.kind !== 'dir' && NAMES.includes(e.name)).map(e => `${dir}/${e.name}`)
  if (depth >= MAX_DEPTH) return found
  const nested = await Promise.all(
    entries
      .filter(e => e.kind === 'dir' && !e.name.startsWith('.') && !SKIP.has(e.name))
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .map(e => discover(fs, `${dir}/${e.name}`, depth + 1)),
  )

  return [...found.sort(), ...nested.flat()]
}

// Reads each start file and every file its `@` imports lead to. A missing import goes in `missing`.
async function load(fs: DocFs, starts: string[], missing: { doc: string; what: string }[] = []) {
  const docs = new Map<string, Doc>()
  const via = new Map<string, string>()
  const queue = [...starts]
  while (queue.length) {
    const path = queue.shift()!
    if (docs.has(path)) continue
    const text = await fs.read(path).catch(() => undefined)
    if (text === undefined) continue
    docs.set(path, { path, text })
    for (const rel of importsOf(text)) {
      const target = resolve(dirOf(path), rel)
      if (!(await fs.exists(target).catch(() => false))) missing.push({ doc: path, what: `${rel} (import)` })
      else if (target !== path) {
        if (!via.has(target)) via.set(target, path)
        queue.push(target)
      }
    }
  }
  for (const [target, from] of via) {
    const doc = docs.get(target)
    if (doc) doc.importedFrom = from
  }

  return docs
}

// Tokens the root CLAUDE.md and its imports put in every session.
export async function alwaysOnTokens(fs: DocFs, root: string) {
  const docs = await load(fs, [`${root}/CLAUDE.md`])

  return [...docs.values()].reduce((sum, d) => sum + estimateTokens(d.text), 0)
}

async function makeTargets(fs: DocFs, dir: string) {
  const text = await fs.read(`${dir}/Makefile`).catch(() => '')

  return new Set([...text.matchAll(/^([\w. -]+?)\s*:(?!=)/gm)].flatMap(m => m[1]!.split(/\s+/)))
}

async function scriptNames(fs: DocFs, dir: string) {
  const json = await fs.read(`${dir}/package.json`).catch(() => '{}')
  try {
    return new Set(Object.keys((JSON.parse(json) as { scripts?: Record<string, string> }).scripts ?? {}))
  } catch {
    return new Set<string>()
  }
}

// The path a backticked span names, or undefined when the span is not a plain file path.
function pathIn(span: string) {
  const first = span.trim().split(/\s+/)[0]!.replace(/(:\d+(-\d+)?)?(#\S*)?$/, '').replace(/\/$/, '')
  if (!/^[\w.@/-]+$/.test(first) || first.startsWith('/') || /^https?:/.test(first) || first.includes('//')) return undefined

  return first
}

async function missingIn(fs: DocFs, doc: Doc, root: string, makes: Set<string>, scripts: Set<string>) {
  const missing: string[] = []
  const exists = (rel: string) => Promise.all([resolve(dirOf(doc.path), rel), resolve(root, rel)].map(p => fs.exists(p).catch(() => false))).then(r => r.some(Boolean))
  for (const { spans } of prose(doc.text)) {
    for (const span of spans) {
      const words = span.trim().split(/\s+/)
      if (words[0] === 'make' && words[1] && /^\w[\w.-]*$/.test(words[1])) {
        if (!makes.has(words[1])) missing.push(`make ${words[1]}`)
        continue
      }
      if (['npm', 'pnpm', 'yarn'].includes(words[0]!) && words[1] === 'run' && words[2] && /^[\w:.-]+$/.test(words[2])) {
        if (!scripts.has(words[2])) missing.push(`${words[0]} run ${words[2]}`)
        continue
      }
      const path = pathIn(span)
      if (!path) continue
      const rooted = path.startsWith('./') || path.startsWith('../')
      // A bare lowercase file name usually points at a module inside some package, so it isn't judged.
      const bare = !path.includes('/') && /^[a-z]/.test(path)
      const checked = !bare && (rooted || (path.includes('/') ? await exists(path.split('/')[0]!) : EXTENSIONS.test(path)))
      if (checked && !(await exists(path))) missing.push(path)
    }
  }

  return [...new Set(missing)]
}

function duplicates(docs: Doc[], root: string) {
  const seen = new Map<string, Set<string>>()
  for (const doc of docs) {
    for (const { line } of prose(doc.text)) {
      const norm = line.trim().replace(/\s+/g, ' ')
      if (norm.length < MIN_DUPLICATE || !/[A-Za-z0-9]/.test(norm)) continue
      const files = seen.get(norm) ?? new Set()
      files.add(label(doc.path, root))
      seen.set(norm, files)
    }
  }

  return [...seen].filter(([, files]) => files.size > 1).map(([line, files]) => `${line.length > 100 ? `${line.slice(0, 97)}...` : line} (${[...files].sort().join(', ')})`)
}

const label = (path: string, root: string) => (path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path)

export async function auditDocs(fs: DocFs, root: string) {
  const unresolved: { doc: string; what: string }[] = []
  const found = await discover(fs, root)
  if (!found.length) return `No CLAUDE.md or AGENTS.md found under ${root}.`
  const loaded = await load(fs, found, unresolved)
  const docs = [...loaded.values()]
  const makes = await makeTargets(fs, root)
  const scripts = await scriptNames(fs, root)
  const lines = ['Instruction files:']
  for (const d of docs) lines.push(`  ${label(d.path, root)}  ${lineCount(d.text)} lines  ~${estimateTokens(d.text)} tokens${d.importedFrom ? `  (imported from ${label(d.importedFrom, root)})` : ''}`)
  lines.push(`Total: ${docs.length} files, ${docs.reduce((t, d) => t + lineCount(d.text), 0)} lines, ~${docs.reduce((t, d) => t + estimateTokens(d.text), 0)} tokens`)
  const missing = [...found.filter(p => !loaded.has(p)).map(p => `${label(p, root)} is a broken link`), ...unresolved.map(m => `${label(m.doc, root)}: ${m.what}`)]
  for (const d of docs) missing.push(...(await missingIn(fs, d, root, makes, scripts)).map(m => `${label(d.path, root)}: ${m}`))
  lines.push(missing.length ? 'Missing paths and commands:' : 'Missing paths and commands: none', ...missing)
  const dupes = duplicates(docs, root)
  lines.push(dupes.length ? 'Duplicated lines:' : 'Duplicated lines: none', ...dupes)

  return lines.join('\n')
}
