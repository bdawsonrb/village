import { expect, test } from 'claude-code/testing'

import { CONFIG_PATH, DEFAULTS, LOCAL_PATH, oneModel, parseConfig, parseConfigs } from './config'

const parse = (text: string | undefined) => {
  const logged: string[] = []
  const config = parseConfig(text, line => logged.push(line))

  return { config, logged }
}
const parseBoth = (committed: string | undefined, local: string | undefined) => {
  const logged: string[] = []
  const config = parseConfigs(committed, local, line => logged.push(line))

  return { config, logged }
}
const json = (lead: unknown) => JSON.stringify({ lead })
const top = (extra: object) => JSON.stringify(extra)

test('no file gives every default and logs nothing', () => {
  expect(parse(undefined)).toEqual({ config: DEFAULTS, logged: [] })
  expect(DEFAULTS).toEqual({
    meetings: true,
    lean: { reads: 3, reportLines: 8 },
    contract: true,
    strikes: true,
    state: 'local',
    review: { codex: false, bots: [] },
    unattended: 'off',
    safety: { protect: ['main', 'master'] },
    merge: 'user',
    models: 'standard',
    prs: 'ask',
    approvals: 'dialog',
    gates: [],
    council: false,
    view: 'full',
  })
})

test('an empty object, an empty lead and unknown keys give the defaults', () => {
  for (const text of ['{}', json({}), json({ other: 1 }), '[]', '5', 'null']) {
    expect(parse(text)).toEqual({ config: DEFAULTS, logged: [] })
  }
})

test('set keys are read and the rest keep their defaults', () => {
  const { config, logged } = parse(json({ meetings: false, strikes: false, lean: { reads: 5 } }))
  expect(config).toEqual({ ...DEFAULTS, meetings: false, strikes: false, lean: { reads: 5, reportLines: 8 } })
  expect(logged).toEqual([])
  expect(parse(json({ contract: false, lean: { reads: 0, reportLines: 0 } })).config).toEqual({ ...DEFAULTS, contract: false, lean: { reads: 0, reportLines: 0 } })
})

test('lean false is both numbers at 0', () => {
  expect(parse(json({ lean: false })).config.lean).toEqual({ reads: 0, reportLines: 0 })
})

test('a file that does not parse logs one line and gives the defaults', () => {
  expect(parse('{nope')).toEqual({ config: DEFAULTS, logged: [`${CONFIG_PATH} does not parse, using the defaults`] })
  expect(parse('')).toEqual({ config: DEFAULTS, logged: [`${CONFIG_PATH} does not parse, using the defaults`] })
})

test('a wrong-typed key logs its name and takes its default, and the other keys are kept', () => {
  const { config, logged } = parse(json({ meetings: 'no', strikes: false, lean: { reads: 'three', reportLines: 12 } }))
  expect(config).toEqual({ ...DEFAULTS, meetings: true, strikes: false, lean: { reads: 3, reportLines: 12 } })
  expect(logged).toEqual([
    `${CONFIG_PATH}: lead.meetings must be true or false, using true`,
    `${CONFIG_PATH}: lead.lean.reads must be a whole number of 0 or more, using 3`,
  ])
})

test('a number that is negative or fractional is wrong-typed, and 0 is valid', () => {
  expect(parse(json({ lean: { reads: -1 } })).logged).toHaveLength(1)
  expect(parse(json({ lean: { reportLines: 2.5 } })).logged).toHaveLength(1)
  expect(parse(json({ lean: { reads: 0 } }))).toEqual({ config: { ...DEFAULTS, lean: { reads: 0, reportLines: 8 } }, logged: [] })
})

test('a lead or lean of the wrong shape logs one line and takes the defaults', () => {
  expect(parse(json('on'))).toEqual({ config: DEFAULTS, logged: [`${CONFIG_PATH}: lead must be an object, using the defaults`] })
  expect(parse(json({ lean: 'short', meetings: false }))).toEqual({
    config: { ...DEFAULTS, meetings: false },
    logged: [`${CONFIG_PATH}: lead.lean must be an object or false, using the defaults`],
  })
})

test('no file gives the default for each new key', () => {
  const { config, logged } = parse(undefined)
  expect(config).toMatchObject({ state: 'local', review: { codex: false, bots: [] }, unattended: 'off', safety: { protect: ['main', 'master'] }, merge: 'user' })
  expect(logged).toEqual([])
})

test('valid new keys are read', () => {
  expect(parse(top({ state: 'repo', review: { codex: true }, unattended: 'off', safety: { protect: ['main', 'release'] } }))).toEqual({
    config: { ...DEFAULTS, state: 'repo', review: { codex: true, bots: [] }, unattended: 'off', safety: { protect: ['main', 'release'] } },
    logged: [],
  })
  expect(parse(top({ safety: { protect: [] } })).config.safety).toEqual({ protect: [] })
})

test('a new key of the wrong type logs one line naming it and takes its default', () => {
  const cases: [string, string, unknown][] = [
    [top({ state: 5 }), 'state', DEFAULTS.state],
    [top({ review: 'yes' }), 'review', DEFAULTS.review],
    [top({ review: { codex: 'on' } }), 'review.codex', DEFAULTS.review],
    [top({ safety: 'yes' }), 'safety', DEFAULTS.safety],
  ]
  for (const [text, key, fallback] of cases) {
    const { config, logged } = parse(text)
    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain(key)
    expect(Object.values(config)).toContainEqual(fallback)
  }
})

test('unattended with an unknown value logs and means off', () => {
  for (const value of ['local', 5]) {
    const { config, logged } = parse(top({ unattended: value }))
    expect(config.unattended).toBe('off')
    expect(logged).toHaveLength(1)
  }
})

test('safety false switches the refusals off and logs nothing', () => {
  expect(parse(top({ safety: false }))).toEqual({ config: { ...DEFAULTS, safety: false }, logged: [] })
})

test('a safety protect that is not a list of strings logs one line and takes main and master', () => {
  for (const protect of ['main', ['main', 3]]) {
    const { config, logged } = parse(top({ safety: { protect } }))
    expect(config.safety).toEqual({ protect: ['main', 'master'] })
    expect(logged).toHaveLength(1)
  }
})

test('the new keys are read even when lead is missing or wrong', () => {
  expect(parse(top({ state: 'repo', lead: 'on' }))).toEqual({
    config: { ...DEFAULTS, state: 'repo' },
    logged: [`${CONFIG_PATH}: lead must be an object, using the defaults`],
  })
  expect(parse(top({ state: 'repo' }))).toEqual({ config: { ...DEFAULTS, state: 'repo' }, logged: [] })
})

test('a bad new key does not disturb lead keys', () => {
  const { config, logged } = parse(top({ lead: { meetings: false }, state: 5 }))
  expect(config).toEqual({ ...DEFAULTS, meetings: false, state: 'local' })
  expect(logged).toHaveLength(1)
})

test('merge key: lead is read, and a bad value logs one line naming it and means user', () => {
  expect(parse(top({ merge: 'lead' }))).toEqual({ config: { ...DEFAULTS, merge: 'lead' }, logged: [] })
  for (const value of ['nobody', 5]) {
    const { config, logged } = parse(top({ merge: value }))
    expect(config.merge).toBe('user')
    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain('merge')
  }
})

test('review bots are read, and a list with a non-string or a string logs one line and means none', () => {
  expect(parse(top({ review: { bots: ['coderabbit'] } }))).toEqual({ config: { ...DEFAULTS, review: { codex: false, bots: ['coderabbit'] } }, logged: [] })
  expect(parse(top({ review: { codex: true } })).config.review).toEqual({ codex: true, bots: [] })
  for (const bots of [['a', 3], 'a']) {
    const { config, logged } = parse(top({ review: { bots } }))
    expect(config.review.bots).toEqual([])
    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain('review.bots')
  }
})

test('council is off by default, true gives the standing seats, and seats can be configured', () => {
  expect(DEFAULTS.council).toBe(false)
  const standing = parse(top({ council: true })).config.council
  expect(standing && Object.keys(standing.seats)).toEqual(['architect', 'simplifier', 'user advocate'])
  const seats = { designer: 'What the village draws', tester: 'What breaks under load' }
  expect(parse(top({ council: { seats } }))).toEqual({ config: { ...DEFAULTS, council: { seats } }, logged: [] })
  expect(parse(top({ council: false })).config.council).toBe(false)
})

test('a council of the wrong shape logs one line naming it and keeps its fallback', () => {
  const standing = parse(top({ council: true })).config.council
  for (const [council, fallback] of [['yes', false], [{ seats: [] }, standing], [{ seats: { architect: 3 } }, standing], [{ seats: {} }, standing]] as const) {
    const { config, logged } = parse(top({ council }))
    expect(config.council).toEqual(fallback)
    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain('council')
  }
})

test('a bad council in the local file keeps the committed seats', () => {
  const seats = { designer: 'What the village draws' }
  const { config, logged } = parseBoth(top({ council: { seats } }), top({ council: { seats: [] } }))
  expect(config.council).toEqual({ seats })
  expect(logged).toHaveLength(1)
  expect(logged[0]).toContain('keeping the committed values')
})

test('with both files missing the result is the defaults', () => {
  expect(parseBoth(undefined, undefined)).toEqual({ config: DEFAULTS, logged: [] })
})

test('no gates key gives an empty list and logs nothing', () => {
  const { config, logged } = parse('{}')
  expect(config.gates).toEqual([])
  expect(logged).toEqual([])
})

test('valid gates are read', () => {
  const gates = [{ name: 'qa', argv: ['make', 'qa'], timeoutMs: 600000, fix: 'run make fmt' }]
  expect(parse(top({ gates }))).toEqual({ config: { ...DEFAULTS, gates }, logged: [] })
})

test('a bad gate entry logs one line and drops only that entry', () => {
  const ok = { name: 'ok', argv: ['a'] }
  const { config, logged } = parse(top({ gates: [
    ok,
    'str',
    { name: '', argv: ['a'] },
    { name: 'x', argv: [] },
    { name: 'y', argv: 'make qa' },
    { name: 'z', argv: ['a', 1] },
    { name: 'w', argv: ['a'], timeoutMs: -5 },
    { name: 'v', argv: ['a'], fix: 3 },
  ] }))
  expect(config.gates).toEqual([ok])
  expect(logged).toEqual([
    `${CONFIG_PATH}: gates[1] must be an object, dropping it`,
    `${CONFIG_PATH}: gates[2] needs a name, dropping it`,
    `${CONFIG_PATH}: gates[3] argv must be a non-empty list of strings, dropping it`,
    `${CONFIG_PATH}: gates[4] argv must be a non-empty list of strings, dropping it`,
    `${CONFIG_PATH}: gates[5] argv must be a non-empty list of strings, dropping it`,
    `${CONFIG_PATH}: gates[6] timeoutMs must be a positive whole number, dropping it`,
    `${CONFIG_PATH}: gates[7] fix must be text, dropping it`,
  ])
})

test('argv must be a list of strings, not a shell string', () => {
  const { config, logged } = parse(top({ gates: [{ name: 'qa', argv: 'make qa' }] }))
  expect(config.gates).toEqual([])
  expect(logged).toHaveLength(1)
  expect(logged[0]).toContain('argv')
})

test('gates that is not a list logs once and keeps the base', () => {
  expect(parse(top({ gates: 'make qa' }))).toEqual({
    config: DEFAULTS,
    logged: [`${CONFIG_PATH}: gates must be a list, using the defaults`],
  })
})

test('the local file\'s gates replace the committed ones whole', () => {
  const gates = [{ name: 'a', argv: ['a'] }, { name: 'b', argv: ['b'] }]
  const committed = top({ gates })
  const local = [{ name: 'c', argv: ['c'] }]
  expect(parseBoth(committed, top({ gates: local })).config.gates).toEqual(local)
  expect(parseBoth(committed, '{}').config.gates).toEqual(gates)
  expect(parseBoth(committed, top({ gates: [] })).config.gates).toEqual([])
})

test('a local gates value that is not a list keeps the committed gates', () => {
  const gates = [{ name: 'a', argv: ['a'] }]
  expect(parseBoth(top({ gates }), top({ gates: 'make qa' }))).toEqual({
    config: { ...DEFAULTS, gates },
    logged: [`${LOCAL_PATH}: gates must be a list, keeping the committed values`],
  })
})

test('a missing local file changes nothing', () => {
  expect(parseBoth(json({ meetings: false }), undefined)).toEqual(parse(json({ meetings: false })))
})

test('local values apply when the committed file is missing', () => {
  expect(parseBoth(undefined, top({ merge: 'lead' }))).toEqual({ config: { ...DEFAULTS, merge: 'lead' }, logged: [] })
})

test('a key in the local file wins over the committed file', () => {
  expect(parseBoth(top({ state: 'repo' }), top({ state: 'local' })).config.state).toBe('local')
})

test('objects merge per nested key', () => {
  expect(parseBoth(top({ review: { codex: true } }), top({ review: { bots: ['x'] } })).config.review).toEqual({ codex: true, bots: ['x'] })
  expect(parseBoth(json({ lean: { reads: 5, reportLines: 9 } }), json({ lean: { reads: 1 } })).config.lean).toEqual({ reads: 1, reportLines: 9 })
})

test('a list or scalar in the local file replaces the committed value whole', () => {
  expect(parseBoth(top({ safety: { protect: ['main', 'release'] } }), top({ safety: { protect: ['dev'] } })).config.safety).toEqual({ protect: ['dev'] })
  expect(parseBoth(top({ safety: { protect: ['main'] } }), top({ safety: false })).config.safety).toBe(false)
})

test('a local file that does not parse logs one line and the committed values still apply', () => {
  expect(parseBoth(top({ state: 'repo' }), '{nope')).toEqual({
    config: { ...DEFAULTS, state: 'repo' },
    logged: [`${LOCAL_PATH} does not parse, keeping the committed values`],
  })
})

test('a committed file that does not parse logs its own name, and the local values apply', () => {
  expect(parseBoth('{nope', top({ merge: 'lead' }))).toEqual({
    config: { ...DEFAULTS, merge: 'lead' },
    logged: [`${CONFIG_PATH} does not parse, using the defaults`],
  })
})

test('a bad local value falls back to the committed value for that key', () => {
  expect(parseBoth(top({ state: 'repo' }), top({ state: 'nobody' }))).toEqual({
    config: { ...DEFAULTS, state: 'repo' },
    logged: [`${LOCAL_PATH}: state must be "repo" or "local", using repo`],
  })
})

test('a bad local merge means user, even over a committed lead', () => {
  expect(parseBoth(top({ merge: 'lead' }), top({ merge: 'nobody' }))).toEqual({
    config: { ...DEFAULTS, merge: 'user' },
    logged: [`${LOCAL_PATH}: merge must be "user" or "lead", using user`],
  })
})

test('a bad local unattended means off, even over a committed integration branch', () => {
  expect(parseBoth(top({ unattended: 'integration-branch' }), top({ unattended: 'nobody' }))).toEqual({
    config: { ...DEFAULTS, unattended: 'off' },
    logged: [`${LOCAL_PATH}: unattended must be "integration-branch" or "off", using off`],
  })
})

test('a bad local value with no committed value falls back to the default', () => {
  expect(parseBoth(undefined, top({ merge: 'nobody' }))).toEqual({
    config: DEFAULTS,
    logged: [`${LOCAL_PATH}: merge must be "user" or "lead", using user`],
  })
})

test('a bad committed value and a bad local value both fall back to the default', () => {
  expect(parseBoth(top({ merge: 5 }), top({ merge: 'nobody' }))).toEqual({
    config: DEFAULTS,
    logged: [
      `${CONFIG_PATH}: merge must be "user" or "lead", using user`,
      `${LOCAL_PATH}: merge must be "user" or "lead", using user`,
    ],
  })
})

test('each log line names the file it came from', () => {
  expect(parseBoth(top({ merge: 'x' }), undefined).logged[0]!.startsWith(`${CONFIG_PATH}:`)).toBe(true)
  expect(parseBoth(undefined, top({ merge: 'x' })).logged[0]!.startsWith(`${LOCAL_PATH}:`)).toBe(true)
  expect(parseBoth(undefined, top({ review: { bots: [1] } })).logged[0]!.startsWith(`${LOCAL_PATH}:`)).toBe(true)
})

test('a wrong-typed key in only one file is logged once', () => {
  expect(parseBoth(top({ merge: 'x' }), undefined).logged).toHaveLength(1)
  expect(parseBoth(undefined, top({ merge: 'x' })).logged).toHaveLength(1)
})

test('a bad local unattended keeps the committed value, and off stays off', () => {
  expect(parseBoth(top({ unattended: 'off' }), top({ unattended: 'nobody' }))).toEqual({
    config: { ...DEFAULTS, unattended: 'off' },
    logged: [`${LOCAL_PATH}: unattended must be "integration-branch" or "off", using off`],
  })
})

test('bad local review values keep the committed review values', () => {
  expect(parseBoth(top({ review: { codex: true } }), top({ review: { codex: 'on', bots: 'a' } }))).toEqual({
    config: { ...DEFAULTS, review: { codex: true, bots: [] } },
    logged: [
      `${LOCAL_PATH}: review.codex must be true or false, using true`,
      `${LOCAL_PATH}: review.bots must be a list of strings, using none`,
    ],
  })
  expect(parseBoth(top({ review: { codex: true } }), top({ review: 5 })).config.review).toEqual({ codex: true, bots: [] })
})

test('bad local lead values keep the committed values', () => {
  expect(parseBoth(json({ lean: { reads: 5 }, strikes: false }), json({ lean: { reads: 'x' }, strikes: 'no' }))).toEqual({
    config: { ...DEFAULTS, strikes: false, lean: { reads: 5, reportLines: 8 } },
    logged: [
      `${LOCAL_PATH}: lead.strikes must be true or false, using false`,
      `${LOCAL_PATH}: lead.lean.reads must be a whole number of 0 or more, using 5`,
    ],
  })
})

test('a bad local safety protect list keeps the committed list', () => {
  expect(parseBoth(top({ safety: { protect: ['main', 'release'] } }), top({ safety: { protect: ['dev', 3] } }))).toEqual({
    config: { ...DEFAULTS, safety: { protect: ['main', 'release'] } },
    logged: [`${LOCAL_PATH}: safety.protect must be a list of strings, using main and release`],
  })
})

test('models takes each preset, each model name and a claude id', () => {
  for (const models of ['standard', 'haiku-first', 'custom', 'fable', 'opus', 'sonnet', 'haiku', 'claude-sonnet-5-5']) {
    expect(parse(top({ models }))).toEqual({ config: { ...DEFAULTS, models }, logged: [] })
  }
})

test('a bad models value logs one line naming models and means standard, in either file', () => {
  for (const value of ['gpt', 3]) {
    const committed = parse(top({ models: value }))
    expect(committed.config.models).toBe('standard')
    expect(committed.logged).toHaveLength(1)
    expect(committed.logged[0]!.startsWith(`${CONFIG_PATH}: models`)).toBe(true)
    const local = parseBoth(top({ models: 'opus' }), top({ models: value }))
    expect(local.config.models).toBe('standard')
    expect(local.logged).toHaveLength(1)
    expect(local.logged[0]!.startsWith(`${LOCAL_PATH}: models`)).toBe(true)
  }
})

test('a malformed claude id logs and means standard, even over a committed model', () => {
  for (const value of ['claude--', 'claude-opus-4-', 'claude-opus--5']) {
    const { config, logged } = parseBoth(top({ models: 'opus' }), top({ models: value }))
    expect(config.models).toBe('standard')
    expect(logged).toHaveLength(1)
    expect(logged[0]!.startsWith(`${LOCAL_PATH}: models`)).toBe(true)
  }
})

test('prs and approvals take their valid values', () => {
  expect(parse(top({ prs: 'auto', approvals: 'rules' }))).toEqual({ config: { ...DEFAULTS, prs: 'auto', approvals: 'rules' }, logged: [] })
  expect(parse(top({ prs: 'ask', approvals: 'dialog' }))).toEqual({ config: DEFAULTS, logged: [] })
})

test('a bad prs or approvals logs one line naming it and means ask or dialog, even over a committed auto or rules', () => {
  expect(parseBoth(top({ prs: 'auto', approvals: 'rules' }), top({ prs: 'nobody', approvals: 'nobody' }))).toEqual({
    config: DEFAULTS,
    logged: [
      `${LOCAL_PATH}: prs must be "ask" or "auto", using ask`,
      `${LOCAL_PATH}: approvals must be "dialog" or "rules", using dialog`,
    ],
  })
  expect(parse(top({ prs: 5 })).config.prs).toBe('ask')
  expect(parse(top({ approvals: 'nobody' })).config.approvals).toBe('dialog')
})

test('a local models, prs or approvals value overrides the committed one', () => {
  expect(parseBoth(top({ models: 'opus', prs: 'ask', approvals: 'dialog' }), top({ models: 'haiku-first', prs: 'auto', approvals: 'rules' }))).toEqual({
    config: { ...DEFAULTS, models: 'haiku-first', prs: 'auto', approvals: 'rules' },
    logged: [],
  })
})

test('oneModel is the model for a model name, and undefined for a preset', () => {
  expect(oneModel('standard')).toBeUndefined()
  expect(oneModel('custom')).toBeUndefined()
  expect(oneModel('haiku-first')).toBeUndefined()
  expect(oneModel('opus')).toBe('opus')
})

test('view key: a name is read, and a bad value logs one line naming it and keeps the committed value', () => {
  expect(parse(top({ view: 'simple' }))).toEqual({ config: { ...DEFAULTS, view: 'simple' }, logged: [] })
  const { config, logged } = parse(top({ view: 'wide' }))
  expect(config.view).toBe('full')
  expect(logged).toHaveLength(1)
  expect(logged[0]).toContain('view')
  expect(parseBoth(top({ view: 'compact' }), top({ view: 'wide' })).config.view).toBe('compact')
  expect(parseBoth(top({ view: 'compact' }), top({ view: 'simple' })).config.view).toBe('simple')
})
