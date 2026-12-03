import type { On } from 'claude-code'

import { getConfig } from './config'

// Reads one line of a command that may continue a quote from the line before. It finds the first heredoc opener outside quotes, comments and escapes, and returns the quote still open at the end. `<<<` is a here-string, not an opener.
function scanLine(line: string, open: string) {
  let quote = open
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (quote) {
      if (c === '\\' && quote === '"') i++
      else if (c === quote) quote = ''
    } else if (c === "'" || c === '"') quote = c
    else if (c === '\\') i++
    else if (c === '#' && (i === 0 || /[\s;&|()`]/.test(line[i - 1]!))) break
    else if (line.startsWith('<<', i) && line[i + 2] !== '<' && line[i - 1] !== '<') {
      const opener = /^<<(-?)\s*(?:'([^']+)'|"([^"]+)"|\\?([^\s'"\\;&|()<>]+))/.exec(line.slice(i))
      if (opener) return { opener, quote: '' }
    }
  }

  return { quote }
}

// A heredoc body is text for another command, so it is dropped while the line that opens it is kept.
// shortcut: an arithmetic `<<`, as in `$((1<<2))`, reads as an opener, so the lines after it are dropped.
// `bodies` collects the bodies of unquoted heredocs, which the shell expands like double-quoted text.
function withoutHeredocs(command: string, bodies?: string[]) {
  const kept: string[] = []
  let quote = ''
  let end: { word: string; stripTabs: boolean; body?: string[] } | undefined
  for (const line of command.split('\n')) {
    if (end !== undefined) {
      if ((end.stripTabs ? line.replace(/^\t+/, '') : line) === end.word) {
        if (end.body) bodies!.push(end.body.join('\n'))
        end = undefined
      } else end.body?.push(line)
      continue
    }
    kept.push(line)
    const scan = scanLine(line, quote)
    quote = scan.quote
    if (scan.opener) {
      const unquoted = scan.opener[4] !== undefined && !scan.opener[0].includes('\\')
      end = { word: (scan.opener[2] ?? scan.opener[3] ?? scan.opener[4])!, stripTabs: scan.opener[1] === '-', body: bodies && unquoted ? [] : undefined }
    }
  }
  if (end?.body) bodies!.push(end.body.join('\n'))

  return kept.join('\n')
}

// Splits a shell command into segments of unquoted words. A quoted argument stays one word, so a flag named inside a commit message is never mistaken for a flag.
// shortcut: no expansion or nested `sh -c "..."` strings, no subshell scope for `cd` and no `--git-dir` or `--work-tree` for the branch lookup, `--repo` read as a refspec, and a stray `<<` in a quoted string hides the lines after it, upgrade if a real bypass shows up.
export function segments(rawCommand: string): string[][] {
  const command = withoutHeredocs(rawCommand)
  const out: string[][] = [[]]
  let word: string | undefined
  let quote = ''
  // The word after a redirection is its file, so it is not an argument.
  let target = false
  // A word with quoted or escaped text is never a file descriptor.
  let quotedWord = false
  const endWord = () => {
    if (word !== undefined) {
      if (target) target = false
      else out[out.length - 1]!.push(word)
    }
    word = undefined
    quotedWord = false
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (quote) {
      if (c === quote) quote = ''
      else if (c === '\\' && quote === '"' && i + 1 < command.length) word += command[++i]!
      else word += c
    } else if (c === "'" || c === '"') {
      quote = c
      word ??= ''
      quotedWord = true
    } else if (c === '\\' && command[i + 1] === '\n') i++
    else if (c === '#' && word === undefined) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i++
    } else if (c === '\\' && i + 1 < command.length) {
      word = (word ?? '') + command[++i]!
      quotedWord = true
    } else if (/\s/.test(c) && c !== '\n') endWord()
    else if (c === '<' || c === '>' || c === '&' && command[i + 1] === '>') {
      // A digit right before a redirection is its file descriptor, as in `2>&1`. `&>` takes no descriptor.
      if (c !== '&' && word !== undefined && !quotedWord && /^\d+$/.test(word)) word = undefined
      else endWord()
      if (c === '>' && command[i + 1] === '|') i++
      while (i + 1 < command.length && '<>&'.includes(command[i + 1]!)) i++
      target = true
    } else if (';&|\n()`'.includes(c)) {
      endWord()
      target = false
      if (out[out.length - 1]!.length) out.push([])
    } else word = (word ?? '') + c
  }
  endWord()

  return out.filter(words => words.length)
}

const WRAPPERS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', 'command', 'sudo', 'env', 'exec', 'time', 'nice', 'nohup', 'timeout'])
const WRAPPER_VALUE_OPTIONS = new Set(['-u', '-g', '-C', '-D', '-U', '-h', '-p', '-R', '-T'])
// The word after these flags is a message or a path, so a flag-looking message is never read as a flag.
const ARG_VALUE_OPTIONS = new Set(['-m', '-F', '-C', '-c', '-t', '--message', '--file', '--author', '--date', '--reuse-message', '--reedit-message', '--template'])
// Subcommands (git config unset, get, ...) only count in the first position, where a value can't be mistaken for one.
const WRITE_FLAGS = new Set(['--unset', '--unset-all', '--replace-all', '--add', '--remove-section', '--rename-section'])
const WRITE_SUBCOMMANDS = new Set(['set', 'unset', 'unset-all', 'replace-all', 'add', 'remove-section', 'rename-section'])
const READ_FLAGS = new Set(['--get', '--get-all', '--get-regexp', '--list', '-l'])
const READ_SUBCOMMANDS = new Set(['get', 'get-all', 'get-regexp', 'list'])
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env'])

// The index of the command word, after wrappers like sudo and env, and VAR=value assignments.
function commandStart(words: string[]) {
  let i = 0
  while (i < words.length) {
    const word = words[i]!
    if (WRAPPERS.has(word)) {
      i++
      while (words[i]?.startsWith('-')) i += WRAPPER_VALUE_OPTIONS.has(words[i]!) || word === 'nice' && words[i] === '-n' || word === 'timeout' && /^(?:-[sk]|--(?:signal|kill-after))$/.test(words[i]!) ? 2 : 1
      // timeout takes its duration before the command.
      if (word === 'timeout') i++
    } else if (/^\w+=/.test(word)) i++
    else break
  }

  return i
}

function gitCall(words: string[]) {
  const i = commandStart(words)
  if (words[i]?.split('/').pop() !== 'git') return undefined
  const rest = words.slice(i + 1)
  let j = 0
  while (j < rest.length && rest[j]!.startsWith('-')) j += GIT_VALUE_OPTIONS.has(rest[j]!) ? 2 : 1

  return { sub: rest[j], args: rest.slice(j + 1), all: rest }
}

function withoutValues(args: string[]) {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (ARG_VALUE_OPTIONS.has(arg)) i++
    else if (arg.startsWith('--') || !/^-[mFCct]./.test(arg)) {
      out.push(arg)
      if (/^-[a-zA-Z]+[mFCct]$/.test(arg)) i++
    }
  }

  return out
}

// A read names the key with nothing after it, or uses a read action, whose optional value is a pattern.
function changesHooksPath(args: string[]) {
  const positional = args.filter(w => !w.startsWith('-'))
  const key = positional.findIndex(w => w.toLowerCase().includes('core.hookspath'))
  if (key === -1) return false
  if (args.some(w => WRITE_FLAGS.has(w)) || WRITE_SUBCOMMANDS.has(positional[0]!)) return true
  if (args.some(w => READ_FLAGS.has(w)) || READ_SUBCOMMANDS.has(positional[0]!)) return false

  return positional.length > key + 1
}

function pushRefusal(args: string[], protect: string[]) {
  for (const arg of args) {
    if (arg.startsWith('--forc') || /^-[a-zA-Z]*f/.test(arg)) return 'a forced push'
    if (arg === '--mirror' || arg === '--all' || arg === '--branches') return `a bulk push (${arg}) that can update protected branches`
    if (arg.startsWith('+')) return 'a forced push (+refspec)'
    if (arg.startsWith('-')) continue
    const dest = (arg.split(':').pop() ?? '').replace(/^refs\/heads\//, '')
    if (dest.includes('*')) return 'a wildcard refspec'
    if (protect.includes(dest)) return `a push that updates or deletes ${dest}`
  }
}

// A push with no destination, or one named HEAD or @, updates the checked-out branch.
async function currentBranchRefusal(args: string[], dirs: string[], fallbackDirs: string[], protect: string[], gitOut: GitOut, switchedTo?: string) {
  const refspecs = args.filter((w, i) => !w.startsWith('-') && !['-o', '--push-option'].includes(args[i - 1]!)).slice(1)
  if (refspecs.length && !refspecs.some(w => ['HEAD', '@'].includes(w.split(':').pop()!))) return
  if (!refspecs.length && args.includes('--tags')) return
  // A failed cd leaves the push running where it started, so a lookup that fails in the cd target is retried there.
  const head = ['symbolic-ref', '--short', 'HEAD']
  let at = dirs
  let branch = switchedTo ?? await gitOut([...at, ...head])
  if (branch === undefined && at !== fallbackDirs) branch = await gitOut([...(at = fallbackDirs), ...head])
  const names = [branch]
  if (!refspecs.length && !switchedTo) names.push((await gitOut([...at, 'rev-parse', '--abbrev-ref', '@{push}']))?.split('/').slice(1).join('/'))
  const hit = names.find(n => n && protect.includes(n))
  if (hit) return `a push that updates ${hit} (the checked-out branch or its upstream)`
}

type GitOut = (argv: string[]) => Promise<string | undefined>

// Returns why the command is refused, or undefined when it may run. `gitOut` runs git and returns its trimmed output, or undefined if git fails.
export async function refusal(command: string, protect: string[], gitOut: GitOut): Promise<string | undefined> {
  // The directories of the `cd` segments so far, which git reads as leading -C values. A target that can't be resolved here (a variable, `~`, `-`), or an earlier checkout or switch, leaves the branch unknown.
  const cds: string[] = []
  let unknownBranch = false
  let switchedTo: string | undefined
  for (const words of segments(command)) {
    const git = gitCall(words)
    if (!git) {
      if (words[0] === 'cd') {
        if (!words[1] || /^[-~$]/.test(words[1])) unknownBranch = true
        else cds.push(words[1])
      }
      continue
    }
    const args = withoutValues(git.args)
    if (git.sub === 'checkout' || git.sub === 'switch') {
      switchedTo = git.args.some(w => /^(-[bBcC]|--orphan|--(force-)?create)$/.test(w)) ? undefined : args.find(w => protect.includes(w))
      unknownBranch = true
    }
    const globals = git.all.slice(0, git.all.length - git.args.length)
    const hooksPath = (w: string) => w.toLowerCase().includes('core.hookspath')
    if (globals.some(hooksPath) || git.sub === 'config' && changesHooksPath(args)) return 'changing core.hooksPath'
    if (args.some(w => w.length > 5 && '--no-verify'.startsWith(w))) return '--no-verify'
    if (git.sub === 'commit' && args.some(w => /^-[^mFCcSu-]*n/.test(w) && /^-[a-zA-Z]+$/.test(w))) return 'commit -n (skips the hooks)'
    if (git.sub === 'push') {
      const why = pushRefusal(args, protect)
      if (why) return why
      if (unknownBranch && !switchedTo) continue
      const own = globals.filter((w, i) => globals[i - 1] === '-C').flatMap(w => ['-C', w])
      const dirs = [...cds.flatMap(w => ['-C', w]), ...own]
      const current = await currentBranchRefusal(args, dirs, own, protect, gitOut, switchedTo)
      if (current) return current
    }
  }
}

// The commands a shell runs inside double quotes, as `$(...)` or backticks. `segments` keeps a quoted word whole, so they are read out here. Single quotes are literal.
// A heredoc body is double-quoted text whose quote marks are literal.
function quotedSubstitutions(command: string, heredoc = false) {
  const out: string[] = []
  let quote = heredoc ? '"' : ''
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (heredoc) quote = '"'
    if (quote === "'") quote = c === "'" ? '' : quote
    else if (c === '\\') i++
    else if (c === '"') quote = quote ? '' : '"'
    else if (c === "'" && !quote) quote = "'"
    else if (quote === '"' && (c === '`' || command.startsWith('$(', i))) {
      const start = i + (c === '`' ? 1 : 2)
      const end = command.indexOf(c === '`' ? '`' : ')', start)
      out.push(command.slice(start, end === -1 ? undefined : end))
      if (end === -1) break
      i = end
    }
  }

  return out
}

// The `gh` calls in a command: the words after `gh` and the positionals among them. `-R` and `--repo` take a value, so it is never read as the subcommand. A `--help` is not an exemption, since it can be a flag's value.
// shortcut: a quoted substitution ends at its first `)`, so a nested one with a quoted `)` can hide a call, upgrade if a real bypass shows up.
function* ghCalls(command: string): Generator<{ rest: string[]; positional: string[] }> {
  for (const words of segments(command)) {
    const i = commandStart(words)
    if (words[i]?.split('/').pop() !== 'gh') continue
    const rest = words.slice(i + 1)
    const positional: string[] = []
    for (let k = 0; k < rest.length; k++) {
      if (rest[k] === '-R' || rest[k] === '--repo') k++
      else if (!rest[k]!.startsWith('-')) positional.push(rest[k]!)
    }
    yield { rest, positional }
  }
  const bodies: string[] = []
  for (const inner of quotedSubstitutions(withoutHeredocs(command, bodies))) yield* ghCalls(inner)
  for (const body of bodies) for (const inner of quotedSubstitutions(body, true)) yield* ghCalls(inner)
}

// A merge of a pull request through the gh CLI, in any segment of the command.
// shortcut: no `gh api` calls to the merge endpoint, no aliases, no `gh pr` spelled through a variable, upgrade if a real bypass shows up.
export function mergeRefusal(command: string): string | undefined {
  for (const { positional } of ghCalls(command)) if (positional[0] === 'pr' && positional[1] === 'merge') return 'gh pr merge'
}

const PR_ACTIONS = ['create', 'new', 'merge', 'comment', 'review', 'edit', 'close', 'reopen', 'ready']
const ISSUE_ACTIONS = ['create', 'new', 'comment', 'edit', 'close', 'reopen', 'delete', 'transfer']
const API_PATHS = ['pulls', 'issues', 'comments', 'reviews', 'merges']
// A method or field flag, alone, attached or in a short-flag group, makes a call a write.
const API_WRITE_FLAG = /^(?:-[a-zA-Z]*[XfF]|--(?:method|field|raw-field|input))/

// A `gh api` call is guarded when it names a pull request, issue or comment path and is not plainly a read, or is a graphql call that is not an inline query. Each check can guard it alone.
// shortcut: any word naming such a path counts as the endpoint, so a repository named `issues`, a `comments` path elsewhere or an explicit GET asks too, upgrade if the dialogs get noisy.
function apiAction(args: string[]) {
  const words = args.filter(w => !w.startsWith('-'))
  // A query read from a file, stdin or --input can hold a mutation the words never show.
  if (words.some(w => w.split('?')[0]!.replace(/^\//, '') === 'graphql') && args.some(w => /mutation/i.test(w) || /^--input|=@/.test(w))) return 'gh api graphql'
  const endpoint = words.find(w => w.split('?')[0]!.split('/').some(s => API_PATHS.includes(s)))
  if (endpoint && args.some(w => API_WRITE_FLAG.test(w))) return `gh api ${endpoint}`
}

// The GitHub action a command takes that the approvals setting guards, or undefined for a read.
// shortcut: no gh aliases beyond `new`, no `gh` through a variable, and a graphql mutation is spotted by the word alone, upgrade if a real bypass shows up.
export function approvalAction(command: string): string | undefined {
  for (const { rest, positional } of ghCalls(command)) {
    const [group, action] = positional
    if (group === 'pr' && PR_ACTIONS.includes(action!) || group === 'issue' && ISSUE_ACTIONS.includes(action!)) return `gh ${group} ${action}`
    if (group === 'api') {
      const why = apiAction(rest.slice(rest.indexOf('api') + 1))
      if (why) return why
    }
  }
}

export const APPROVAL_ASK = 'Village asks you before '

export function registerSafety(on: On) {
  // The command is matched before any await, so only a guarded command reads the config.
  on('tool.check', { tool: 'Bash' }, async ($, e, next) => {
    const action = approvalAction(String((e.input as { command?: unknown }).command ?? ''))
    if (!action) return next(e)
    try {
      if ((await getConfig($)).approvals !== 'dialog') return next(e)
      if (e.agentId !== undefined) {
        $.ui.log(`approval refused for agent ${e.agentId}: ${action}`)

        return { decision: 'deny', reason: `Refused: ${action} from a teammate. With "approvals": "dialog" only the lead runs it, and the person approves it. Push your branch, put any PR title and description in a file in your worktree, and report to the lead so it can run it.` }
      }
      // A deny beneath, such as the person's own rule, still stands.
      const below = await next(e)

      return below.decision === 'deny' ? below : { decision: 'ask', reason: `${APPROVAL_ASK}${action}. "approvals": "rules" in .claude/village.json turns this off.` }
    } catch {
      return { decision: 'deny', reason: 'Refused: the approvals guard could not check this command.' }
    }
  })
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    try {
      const config = await getConfig($)
      if (config.safety === false) return next(e)
      if (e.agentId !== undefined && mergeRefusal(e.command)) {
        $.ui.log(`merge refused for agent ${e.agentId}: gh pr merge`)

        return { deny: `Refused: gh pr merge from a teammate. Only the lead merges, so report the PR as ready and say so. "safety": false in .claude/village.json turns this guard off.` }
      }
      const gitOut: GitOut = async argv => {
        const { exitCode, stdout } = await $.process.run(['git', ...argv])

        return exitCode === 0 ? stdout.trim() : undefined
      }
      const why = await refusal(e.command, config.safety.protect, gitOut)
      if (why) return { deny: `Refused: ${why}. Village's safety guard blocks it for every agent, and "safety": false in .claude/village.json turns it off.` }
    } catch {
      return { deny: 'Refused: the safety guard could not check this command.' }
    }

    return next(e)
  })
}
