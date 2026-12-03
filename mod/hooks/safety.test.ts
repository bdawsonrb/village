import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { approvalAction, mergeRefusal, refusal as refusalWith } from './safety'

const PROTECT = ['main', 'master']

// A stub for git: `branch` is checked out and tracks its own name on origin, and undefined makes every call fail.
const refusal = (command: string, protect: string[], branch: string | undefined = 'feature') =>
  refusalWith(command, protect, async argv => argv.includes('symbolic-ref') ? branch : branch && `origin/${branch}`)

const REFUSED = [
  'git commit --no-verify -m x',
  'git commit -m x --no-verify',
  'git push --no-verify',
  'git commit -n -m x',
  'git commit -m x -n',
  'git commit -anm x',
  'git -C sub commit -n',
  'git -c core.hooksPath=/dev/null commit -m x',
  'git config core.hooksPath /tmp/h',
  'git config --unset core.hooksPath',
  'git config --add core.hooksPath x',
  'git config --local core.hooksPath .hooks',
  'git config unset core.hooksPath',
  'git config set core.hooksPath x',
  'git config core.hooksPath get',
  'git config core.hooksPath list',
  'git push -f',
  'git push -f origin feature',
  'git push origin feature -f',
  'git push --force',
  'git push origin feature --force',
  'git push --force-with-lease',
  'git push origin +feature',
  'git push origin +HEAD:feature',
  'git push origin main',
  'git push -u origin main',
  'git push origin HEAD:main',
  'git push origin :main',
  'git push origin refs/heads/main',
  'git push origin HEAD:refs/heads/main',
  'git push origin --delete main',
  'git push origin master',
  'cd x && git push -f',
  'ls; git commit -n',
  'true || git push origin main',
  'echo hi | git push --force',
  'FOO=1 git push -f',
  '/usr/bin/git push -f',
  '(git push -f)',
  'git push -f origin x <<EOF\nbody\nEOF',
  'cat <<EOF\nx\nEOF\ngit push -f',
  'sudo -n git push -f origin feature',
  'nice -n 5 git push origin main',
  'git commit --no-veri -m x',
  'git commit -anm x',
  'git push --forc origin feature',
  'if true; then git commit -n -m x; fi',
  'for b in a; do git push origin main; done',
  'git push --branches origin',
  'env -i git push -f',
  'sudo -u root git push origin main',
  'git push --mirror origin',
  'git push --all origin',
  'timeout 30 git push -f',
  'timeout -s KILL 30 git push -f',
  'timeout -k 5 30 git push -f origin main',
  'timeout --signal KILL 30 git push -f',
  'timeout --kill-after 5 30 git push -f',
  'timeout --signal=KILL 30 git push -f',
  'git push origin "refs/heads/*:refs/heads/*"',
  'git \\\n  push origin main',
  'git -c "core.hooksPath=/x" commit -m y',
  'git commit -m ">x" --no-verify',
  'git config core.hooksPath "2">out',
]
const ALLOWED = [
  'git commit -m "explain the -n flag"',
  "git commit -m 'skip --no-verify'",
  'git commit -am "fix"',
  'git commit -m "a; git push -f"',
  'git push origin fix-main-loop',
  'git push -u origin feature',
  'git push',
  'git push origin HEAD',
  'git push -u origin HEAD',
  'git push origin @',
  'git push origin',
  'git push --tags',
  'git push --dry-run origin feature',
  'git status && git log -n 3',
  'git config user.name x',
  'echo "git push -f"',
  'ls -n',
  "cat <<'EOF'\ngit push -f origin feature\nEOF",
  'cat <<-EOF\n\tgit commit -n\n\tEOF',
  'gh pr create --body-file - <<"END"\ngit push origin main\nEND',
  'git commit -m "-n fix"',
  'git log --grep core.hooksPath',
  'git commit -am "--no-verify"',
  'git commit -am "-n"',
  'git config --get core.hooksPath',
  'git config core.hooksPath',
  'git config --local core.hooksPath',
  'git config --get core.hooksPath ".*"',
  'git config --get-all core.hooksPath ".*"',
  'git config get core.hooksPath',
  'git config --file get core.hooksPath',
  'git config --unset user.name',
  'git config --add remote.origin.fetch +refs/x:refs/y',
  'git status --short && git log --oneline -2 && cat .githooks/pre-commit 2>/dev/null || ls githooks; git config core.hooksPath',
  'git commit -m "--no-verify"',
  'git commit -m "-n"',
  'git commit -m "document core.hooksPath"',
  'git commit -F msg.txt',
  'env FOO=1 git push origin feature',
]

test('every refused spelling is refused', async () => {
  for (const command of REFUSED) expect([command, (await refusal(command, PROTECT)) !== undefined]).toEqual([command, true])
})

test('every allowed command is allowed', async () => {
  for (const command of ALLOWED) expect([command, await refusal(command, PROTECT)]).toEqual([command, undefined])
})

test('a configured protect list replaces the default', async () => {
  expect(await refusal('git push origin develop', ['develop'])).toBeDefined()
  expect(await refusal('git push origin main', ['develop'])).toBeUndefined()
})

const ON_MAIN = ['git push', 'git push -o ci.skip origin', 'git push --push-option ci.skip', 'git push origin', 'git push origin HEAD', 'git push -u origin HEAD', 'git push origin @', 'git -C sub push', 'cd x && git push']

test('a redirection after a push to a remote does not hide the checked-out protected branch', async () => {
  expect(await refusal('git push origin &>log', PROTECT, 'main')).toContain('checked-out branch')
})

test('a push with no destination, or HEAD or @, is refused on a protected branch', async () => {
  for (const command of ON_MAIN) expect([command, await refusal(command, PROTECT, 'main')]).toEqual([command, expect.stringContaining('checked-out branch')])
})

test('a push to a named branch, or with git failing, is not a current-branch push', async () => {
  expect(await refusal('git push origin feature', PROTECT, 'main')).toBeUndefined()
  expect(await refusal('git push --tags', PROTECT, 'main')).toBeUndefined()
  for (const command of ON_MAIN) expect([command, await refusal(command, PROTECT, undefined)]).toEqual([command, undefined])
})

test('a push after cd reads the branch of the directory it cd-ed to', async () => {
  const gitOut = async (argv: string[]) => argv.includes('symbolic-ref') ? (argv[1] === 'wt' ? 'feature' : 'main') : undefined
  expect(await refusalWith('cd wt && git push', PROTECT, gitOut)).toBeUndefined()
  expect(await refusalWith('cd main-checkout && git push', PROTECT, gitOut)).toContain('checked-out branch')
  expect(await refusalWith('git -C wt push', PROTECT, gitOut)).toBeUndefined()
  expect(await refusalWith('git push', PROTECT, gitOut)).toContain('checked-out branch')
  expect(await refusalWith('cd $WT && git push', PROTECT, gitOut)).toBeUndefined()
  expect(await refusalWith('cd - && git push', PROTECT, gitOut)).toBeUndefined()
  expect(await refusalWith('git switch -c feature && git push -u origin HEAD', PROTECT, gitOut)).toBeUndefined()
  expect(await refusalWith('git checkout -b feature && git push', PROTECT, gitOut)).toBeUndefined()
  expect(await refusalWith('cd wt && git checkout main && git merge feature && git push', PROTECT, gitOut)).toContain('main')
  expect(await refusalWith('git switch main && git push origin HEAD', PROTECT, gitOut)).toContain('main')
  expect(await refusalWith('git checkout -b fix main && git push -u origin HEAD', PROTECT, gitOut)).toBeUndefined()
  expect(await refusalWith('git switch -c fix main && git push -u origin HEAD', PROTECT, gitOut)).toBeUndefined()
  expect(await refusalWith('git switch main && git switch feature && git push', PROTECT, gitOut)).toBeUndefined()
})

test('a cd to a missing directory falls back to where the push started', async () => {
  const gitOut = async (argv: string[]) => argv.includes('missing') ? undefined : argv.includes('symbolic-ref') ? 'main' : undefined
  expect(await refusalWith('cd missing; git push', PROTECT, gitOut)).toContain('checked-out branch')
  expect(await refusalWith('cd missing || git push', PROTECT, gitOut)).toContain('checked-out branch')
})

test('a bare push is refused when its upstream is a protected branch', async () => {
  const gitOut = async (argv: string[]) => argv.includes('symbolic-ref') ? 'feature' : 'origin/main'
  expect(await refusalWith('git push', PROTECT, gitOut)).toContain('main')
  expect(await refusalWith('git push origin HEAD', PROTECT, gitOut)).toBeUndefined()
})

const run = (on: Parameters<TestBody>[1], config?: string, logged?: string[]) => {
  mock.env(on, {})
  mock.clock(on)
  mock.session(on)
  on('fs.write', () => ({ value: undefined }))
  on('fs.exists', () => ({ value: false }))
  on('agent.list', () => ({ value: [] }))
  on('ui.panes', () => ({ value: [] }))
  on('tool.list', () => ({ value: [] as never }))
  on('fs.read', () => {
    if (config === undefined) throw new Error('no such file')

    return { value: config }
  })
  on('ui.log', (_, e) => {
    logged?.push(e.text)

    return { value: undefined }
  })
  on('command.register', () => ({ value: { command: 'village', args: '' } }))
  on('tool.call', () => ({ result: {} }))
  on('tool.check', () => ({ decision: 'allow' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.set', () => ({ value: {} }))
}
const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const
const bash = ($: Parameters<TestBody>[0], command: string) => $.tool.call({ tool: 'Bash', command } as never)
const bashAs = ($: Parameters<TestBody>[0], command: string, agentId: string) => $.tool.call({ tool: 'Bash', command, agentId } as never)

test('the Bash guard refuses a force push and lets ls through', async ($, on) => {
  run(on)
  await $.session.start(START)
  expect((await bash($, 'git push -f')).deny).toContain('forced push')
  expect((await bash($, 'ls')).deny).toBeUndefined()
})

test('the Bash guard reads the current branch through git', async ($, on) => {
  run(on)
  on('process.run', (_, e) => ({ value: { exitCode: 0, stdout: e.argv.includes('symbolic-ref') ? 'main\n' : 'origin/main\n', stderr: '' } as never }))
  await $.session.start(START)
  expect((await bash($, 'git push')).deny).toContain('checked-out branch')
})

test('"safety": false turns the guard off', async ($, on) => {
  run(on, '{"safety": false}')
  await $.session.start(START)
  expect((await bash($, 'git push -f')).deny).toBeUndefined()
})

test('a guard that throws refuses the call', async ($, on) => {
  run(on)
  await $.session.start(START)
  expect((await $.tool.call({ tool: 'Bash' } as never)).deny).toContain('could not check')
})

const MERGES = [
  'gh pr merge 5',
  'gh pr merge 5 --squash',
  'gh pr merge --auto 5',
  'cd x && gh pr merge 5',
  'ls; gh pr merge 5',
  'true || gh pr merge 5',
  '(gh pr merge 5)',
  'gh pr merge "5"',
  '"gh" pr merge 5',
  'gh pr "merge" 5',
  'gh -R o/r pr merge 5',
  'gh pr merge -R o/r 5',
  'gh pr merge --repo o/r 5',
  '/usr/local/bin/gh pr merge 5',
  'FOO=1 gh pr merge 5',
  'sudo gh pr merge 5',
  'if true; then gh pr merge 5; fi',
  'echo hi | gh pr merge 5',
  '>/dev/null gh pr merge 5',
  '2> err.log gh pr merge 5',
  '2>&1 gh pr merge 5',
  '&>out gh pr merge 5',
  'gh > out pr merge 5',
  'ls # <<EOF\ngh pr merge 5',
  'ls;# <<EOF\ngh pr merge 5',
  'gh pr merge>out 5',
  'cat <<< "x"\ngh pr merge 5',
  'gh pr >| x merge 5',
  'cat <<EOF\n  EOF\nEOF\ngh pr merge 5',
  'cat <<PR-NOTES\nbody\nPR-NOTES\ngh pr merge 5',
  "echo 'limit << $count'\ngh pr merge 5",
  'echo "one\n<< two"\ngh pr merge 5',
  'gh pr merge --help',
  'gh pr merge 5 -h',
  'gh pr merge 5 --subject -h',
  'echo "$(gh pr merge 5)"',
  'cat <<EOF\nrun $(gh pr merge 5)\nEOF',
]
const NOT_MERGES = [
  'gh pr view 5',
  'gh pr list',
  'gh pr checks 5',
  'gh pr merge-base',
  'gh issue merge 5',
  'git merge main',
  'echo "gh pr merge 5"',
  'git commit -m "gh pr merge 5"',
  "cat <<'EOF'\ngh pr merge 5\nEOF",
  'cat <<EOF\n  EOF\ngh pr merge 5\nEOF',
  'echo "\\" # " <<EOF\ngh pr merge 5\nEOF',
  'gh pr create --title merge',
  'gh pr view 5 # ; gh pr merge 5',
  "echo '$(gh pr merge 5)'",
]

test('every merge spelling is refused by mergeRefusal', () => {
  for (const command of MERGES) expect([command, mergeRefusal(command)]).toEqual([command, 'gh pr merge'])
})

test('read-only and look-alike commands pass mergeRefusal', () => {
  for (const command of NOT_MERGES) expect([command, mergeRefusal(command)]).toEqual([command, undefined])
})

test("a teammate's gh pr merge is denied and logged", async ($, on) => {
  const logged: string[] = []
  run(on, undefined, logged)
  await $.session.start(START)
  expect((await bashAs($, 'gh pr merge 5', 'impl-1')).deny).toContain('gh pr merge')
  expect(logged.filter(line => line.includes('merge refused'))).toEqual([expect.stringContaining('impl-1')])
})

for (const config of [undefined, '{"merge":"user"}', '{"merge":"lead"}', '{"unattended":"integration-branch"}']) {
  test(`the lead's gh pr merge passes with config ${config ?? 'absent'}`, async ($, on) => {
    run(on, config)
    await $.session.start(START)
    expect((await bash($, 'gh pr merge 5')).deny).toBeUndefined()
  })
}

test("a teammate's gh pr view passes", async ($, on) => {
  run(on)
  await $.session.start(START)
  expect((await bashAs($, 'gh pr view 5', 'impl-1')).deny).toBeUndefined()
})

test('"safety": false lets a teammate merge', async ($, on) => {
  run(on, '{"safety": false}')
  await $.session.start(START)
  expect((await bashAs($, 'gh pr merge 5', 'impl-1')).deny).toBeUndefined()
})

test("a teammate's merge after cd is denied", async ($, on) => {
  run(on)
  await $.session.start(START)
  expect((await bashAs($, 'cd x && gh pr merge 5', 'impl-1')).deny).toContain('gh pr merge')
})

const GUARDED = [
  'gh pr create --fill',
  'gh pr merge 12 --merge',
  'gh pr merge -R o/r 12',
  'gh pr comment 3 -b x',
  'gh pr review 3 --approve',
  'gh pr edit 3 --title x',
  'gh pr close 3',
  'gh pr reopen 3',
  'gh pr ready 3',
  'gh issue create -t x',
  'gh issue comment 4 -b y',
  'gh issue edit 4 --title x',
  'gh issue close 4',
  'gh issue reopen 4',
  'gh issue delete 4',
  'gh issue transfer 4 o/other',
  'cd x && gh pr create',
  'env GH_TOKEN=x gh pr create',
  'timeout 30 gh pr create',
  'sudo -n timeout 30 gh pr merge 5',
  'timeout -s KILL 30 gh pr create',
  'timeout -k 5 30 gh pr create',
  'timeout --signal KILL 30 gh pr create',
  'timeout --kill-after 5 30 gh pr create',
  'timeout --signal=KILL 30 gh pr create',
  'gh api graphql --input q.json',
  'gh api graphql -F query=@q.graphql',
  'gh api graphql -f query=@-',
  'gh api graphql repos/o/r/issues/3/comments -f body=x',
  'cat <<EOF\nrun $(gh pr create)\nEOF',
  'cat <<EOF\nit\'s `gh pr create`\nEOF',
  'gh pr create --help',
  'gh pr merge 3 -h',
  'gh pr create --fill --title -h',
  'gh pr new',
  'gh issue new',
  'echo "$(gh pr create)"',
  'echo "`gh pr create`"',
  'x="$(gh pr merge 5)"',
  'echo "$(echo "x") $(gh pr create)"',
  'cat > notes.md <<EOF\nit\'s done\nEOF\necho "$(gh pr create)"',
  '~/bin/gh pr create',
  '"$HOME/bin/gh" pr create',
  '\\gh pr create',
  'command gh pr create',
  'echo $(gh pr create)',
  'gh api -X GET repos/o/r/issues -f state=open',
  'gh api --method=HEAD repos/o/r/issues/3',
  'gh api -iXDELETE repos/o/r/issues/comments/9',
  'gh api -ifbody=x repos/o/r/issues/3/comments',
  'gh api repos/o/r/issues/3/comments -f body=x',
  'gh api -X POST repos/o/r/pulls/3/reviews',
  'gh api -XPOST repos/o/r/pulls/3/reviews',
  'gh api --method=PATCH /repos/o/r/issues/comments/9 -f body=y',
  'gh api --method DELETE repos/o/r/pulls/comments/9',
  'gh api repos/o/r/pulls -f title=t -f head=b -f base=main',
  'gh api repos/o/r/pulls -fbase=main',
  'gh api repos/o/r/pulls --input body.json',
  'gh api -X PUT repos/o/r/pulls/3/merge',
  'gh api -H "Accept: x" -X POST repos/o/r/commits/abc/comments -f body=x',
  'gh api -X POST repos/o/r/merges -f base=a',
  'gh api graphql -f query=\'mutation { addComment }\'',
  'gh api /graphql -f query=\'mutation { addComment }\'',
]
const UNGUARDED = [
  'gh pr view 3',
  'gh pr diff 3',
  'gh pr list',
  'gh pr checks 3',
  'gh issue view 4',
  'gh issue list',
  'gh api repos/o/r/pulls/3/comments',
  'gh api -H "Accept: x" --paginate repos/o/r/pulls',
  'echo "$(git status)"',
  'cat > notes.md <<\'EOF\'\nThe lead runs "$(gh pr create --fill)" later.\nEOF',
  "echo '$(gh pr create)'",
  'cat <<"EOF"\n$(gh pr create)\nEOF',
  'cat <<\\EOF\n$(gh pr create)\nEOF',
  "git commit -m \"it's $(date)\"",
  'gh api -X POST repos/o/r/git/refs -f ref=x',
  'gh api graphql -f query=\'query { viewer { login } }\'',
  'git commit -m "gh pr create"',
  "git commit -m 'Guard `gh pr merge` with a dialog'",
  'echo gh pr merge',
  'git push origin feature',
]

test('every guarded gh spelling names its action', () => {
  for (const command of GUARDED) expect([command, approvalAction(command)]).toEqual([command, expect.stringMatching(/^gh (pr|issue|api)/)])
})

test('read-only and look-alike commands are not guarded', () => {
  for (const command of UNGUARDED) expect([command, approvalAction(command)]).toEqual([command, undefined])
})

const checkBash = ($: Parameters<TestBody>[0], command: string, agentId?: string) =>
  $.tool.check({ tool: 'Bash', input: { command }, tool_use_id: 'u', agentId, approver: 'person' })

test("the lead's gh pr create raises a dialog that names it", async ($, on) => {
  run(on)
  await $.session.start(START)
  const verdict = await checkBash($, 'gh pr create --fill')
  expect(verdict.decision).toBe('ask')
  expect(verdict.reason).toContain('gh pr create')
})

test("a teammate's guarded command is denied with the hand-over text and logged", async ($, on) => {
  const logged: string[] = []
  run(on, undefined, logged)
  await $.session.start(START)
  const verdict = await checkBash($, 'gh pr create --fill', 'impl-1')
  expect(verdict.decision).toBe('deny')
  expect(verdict.reason).toContain('report to the lead')
  expect(logged.filter(line => line.includes('approval refused'))).toEqual([expect.stringContaining('impl-1')])
})

test('"approvals": "rules" leaves the verdict from beneath', async ($, on) => {
  run(on, '{"approvals":"rules"}')
  await $.session.start(START)
  expect((await checkBash($, 'gh pr create --fill')).decision).toBe('allow')
  expect((await checkBash($, 'gh pr create --fill', 'impl-1')).decision).toBe('allow')
})

test("a deny from beneath, such as the person's own rule, stands", async ($, on) => {
  on('tool.check', { tool: 'Bash' }, () => ({ decision: 'deny', reason: 'own rule' }))
  run(on)
  await $.session.start(START)
  expect(await checkBash($, 'gh pr create --fill')).toMatchObject({ decision: 'deny', reason: 'own rule' })
})

test('an unguarded command is never asked', async ($, on) => {
  run(on)
  await $.session.start(START)
  expect((await checkBash($, 'gh pr view 3')).decision).toBe('allow')
  expect((await checkBash($, 'git push origin feature', 'impl-1')).decision).toBe('allow')
})
