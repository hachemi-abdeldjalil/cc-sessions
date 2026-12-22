import { expect, mock, test } from 'claude-code/testing'

import { toView } from '../hooks/register'

const NOW = Date.now() / 1000
const DATA = [
  {
    path: '/Users/me/shop', name: 'shop', active: 2,
    sessions: [
      { id: 'aaaa-1', key: 'k-aaaa-1', done: false, title: 'Fix checkout', ask: 'Should I merge it?', mtime: NOW - 60 },
      { id: 'aaaa-2', key: 'k-aaaa-2', done: false, title: 'Old question', ask: 'Ship it?', mtime: NOW - 30 * 86400 },
      { id: 'aaaa-3', key: 'k-aaaa-3', done: false, title: 'Add tests', ask: '', mtime: NOW - 3600 },
    ],
  },
  { path: 'SSH:/root', name: 'SSH · root', active: 0, sessions: [{ id: 'bbbb-1', key: 'k-bbbb-1', done: false, title: 'Mail', ask: 'Which one?', mtime: NOW - 120 }] },
]

const PANE = {
  plugin: 'cc-sessions', component: 'Pane', requestId: 'cc-sessions',
  props: { title: 'Sessions', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

test('toView counts only questions from the last 7 days', () => {
  const v = toView(DATA, 5)
  expect(v.projects[0]?.name).toBe('shop')
  expect(v.projects[0]?.waiting).toBe(1)
  expect(v.mtimeMs).toBe(5)
})

test('the pane shows what waits, and a press opens that session', async ($, on) => {
  const clock = mock.clock(on, { now: 1000 })
  mock.env(on, { HOME: '/Users/me' })
  const ran: string[][] = []
  on('command.register', () => ({ value: { command: 'sessions' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: 42, isLink: false } }))
  on('fs.read', (_, e) => {
    expect(e.path).toBe('/Users/me/.cache/cc-sessions/data.json')
    return { value: JSON.stringify(DATA) }
  })
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(2000)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^Waiting on you \(2\)/ }))).toBeDefined()
    expect((await ui.find({ type: 'Text', text: 'Should I merge it?' }))).toBeDefined()
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'wb-aaaa-1' })
  expect(ran).toEqual([['open', 'claude://resume?session=aaaa-1']])
  // SSH sessions live on another machine: no button to open them here
  expect(await ui.find({ key: 'wb-bbbb-1' })).toBeUndefined()
  await ui.unmount()
})

const BAND = {
  plugin: 'cc-sessions', component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const

test('the row counts what waits, and its button opens the pane', async ($, on) => {
  const clock = mock.clock(on, { now: 1000 })
  mock.env(on, { HOME: '/Users/me' })
  const opened: string[] = []
  on('command.register', () => ({ value: { command: 'sessions' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: 42, isLink: false } }))
  on('fs.read', () => ({ value: JSON.stringify(DATA) }))
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(2000)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Text', text: '2 sessions waiting on you' })).toBeDefined()
    await ui.press({ key: 'open-sessions' })
    await ui.unmount()
  }
  // one by itself at the start, then one per press
  expect(opened).toEqual(Array(5).fill('cc-sessions'))
})

test('a waiting session past the newest 8 is still listed', () => {
  const sessions = Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, key: 'k', done: false, title: 't', ask: i === 11 ? 'Ok?' : '', mtime: NOW - i * 60 }))
  const p = toView([{ path: '/a', name: 'a', active: 12, sessions }], 1).projects[0]
  expect(p?.waiting).toBe(1)
  expect(p?.sessions.map(s => s.id)).toContain('s11')
})

test('Mark done and Undo save the shared mark, and retry when the app wrote first', async ($, on) => {
  const clock = mock.clock(on, { now: 1000 })
  mock.env(on, { HOME: '/Users/me' })
  const MARKS = '/Users/me/.local/share/cc-sessions/done.json'
  let marks = JSON.stringify({ other: 'x' })
  let version = 1
  let misses = 1
  on('command.register', () => ({ value: { command: 'sessions' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', (_, e) => ({ value: { kind: 'file', size: 1, mtimeMs: 42, isLink: false, version: e.path === MARKS ? version : 1 } }))
  on('fs.read', (_, e) => ({ value: e.path === MARKS ? marks : JSON.stringify(DATA) }))
  on('fs.write', (_, e) => {
    expect(e.path).toBe(MARKS)
    if (misses-- > 0) {
      marks = JSON.stringify({ other: 'x', app: 'y' })
      version++
      return { value: { isSet: false, version } }
    }
    marks = e.text
    return { value: { isSet: true, version: ++version } }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(2000)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'wd-aaaa-1' })
  expect(JSON.parse(marks)).toEqual({ other: 'x', app: 'y', 'aaaa-1': 'k-aaaa-1' })
  expect(await ui.find({ type: 'Text', text: 'Waiting on you (1)' })).toBeDefined()

  await ui.press({ key: 'pb-/Users/me/shop' })
  expect((await ui.find({ key: 'sd-aaaa-1' }))?.text).toBe('Undo done')
  await ui.press({ key: 'sd-aaaa-1' })
  expect(JSON.parse(marks)).toEqual({ other: 'x', app: 'y' })
  await ui.unmount()
})

for (const [surface, times] of [[null, 1], ['desktop', 1], ['terminal', 0]] as const) {
  test(`the pane opens by itself ${times} time(s) when a session starts on ${surface}`, async ($, on) => {
    mock.clock(on, { now: 1000 })
    mock.env(on, { HOME: '/Users/me' })
    let opened = 0
    on('command.register', () => ({ value: { command: 'sessions' } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('ui.open', () => {
      opened++
      return { value: { isPlaced: true } }
    })
    // a reload raises session.start again: a pane you closed must stay closed
    await $.session.start({ cwd: '/', surface, isInteractive: surface !== null })
    await $.session.start({ cwd: '/', surface, isInteractive: surface !== null })
    expect(opened).toBe(times)
  })
}
